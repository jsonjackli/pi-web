import { existsSync, readdirSync, readFileSync, statSync, unlinkSync } from "fs";
import { join } from "path";
import type { RuntimeAgentEvent } from "../../../lib/agent-runtime";
import { LocalAgentRuntime } from "../../../lib/local-agent-runtime";
import { buildSessionContext, invalidateSessionPathCache, listAllSessions, resolveSessionPath } from "../../../lib/session-reader";
import { loadPiCodingAgent } from "../../../lib/pi-coding-agent-loader";
import type { BridgeApprovalRequest, BridgeCommandRequest, BridgeRequestName } from "../../../lib/bridge/protocol";
import { createWorkerPolicy, evaluateCommand, evaluateCwd, type WorkerPolicy } from "./policy";

type HandlerResult = unknown;
type Handler = (request: BridgeCommandRequest) => Promise<HandlerResult>;
const IGNORED_NAMES = new Set(["node_modules", ".git", ".next", "dist", "build", "__pycache__", ".turbo", ".cache", "coverage", ".DS_Store"]);
const TEXT_PREVIEW_MAX_BYTES = 256 * 1024;

function requireString(value: unknown, name: string): string {
  if (typeof value !== "string" || !value) throw new Error(`${name} is required`);
  return value;
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function optionalStringArray(value: unknown): string[] | undefined {
  return Array.isArray(value) && value.every((item) => typeof item === "string") ? value : undefined;
}

async function getSessionFileOrThrow(sessionId: string): Promise<string> {
  const filePath = await resolveSessionPath(sessionId);
  if (!filePath) throw new Error(`Session not found: ${sessionId}`);
  return filePath;
}

export class LocalWorkerCommandHandlers {
  private readonly runtime = new LocalAgentRuntime();
  private readonly subscriptions = new Map<string, () => void>();

  constructor(
    private readonly onAgentEvent: (input: { workerId: string; sessionId: string; event: RuntimeAgentEvent }) => void,
    private readonly requestApproval: (request: BridgeApprovalRequest) => Promise<boolean>,
    private readonly policy: WorkerPolicy = createWorkerPolicy(),
    private readonly syncModelsConfig: () => Promise<unknown> = async () => ({ ok: true, skipped: true }),
  ) {}

  async handle(request: BridgeCommandRequest): Promise<HandlerResult> {
    const handler = this.handlers[request.name];
    if (!handler) throw new Error(`Unsupported worker command: ${request.name}`);
    return handler(request);
  }

  private readonly handlers: Record<BridgeRequestName, Handler> = {
    start_session: async (request) => {
      const payload = request.payload ?? {};
      const cwd = requireString(payload.cwd, "cwd");
      const workspaceId = optionalString(payload.workspaceId);
      const workspace = this.policy.workspaces?.find((item) => {
        if (workspaceId) return item.workspaceId === workspaceId;
        return item.cwd === cwd;
      });
      if (this.policy.workspaces && this.policy.workspaces.length > 0 && !workspace) {
        throw new Error(`Workspace is not registered on this worker: ${workspaceId ?? cwd}`);
      }
      if (!existsSync(cwd)) throw new Error(`Directory does not exist: ${cwd}`);
      await this.enforcePolicy(request, evaluateCwd(cwd, this.policy));

      const { session, realSessionId } = await this.runtime.startSession({
        sessionId: optionalString(payload.sessionId) ?? `__worker_new__${Date.now()}`,
        sessionFile: optionalString(payload.sessionFile) ?? "",
        cwd,
        toolNames: optionalStringArray(payload.toolNames),
      });
      this.subscribeToSession(request.workerId, realSessionId);

      return {
        sessionId: realSessionId,
        sessionFile: session.sessionFile,
      };
    },

    send_command: async (request) => {
      const sessionId = request.sessionId ?? requireString(request.payload?.sessionId, "sessionId");
      const command = request.payload?.command;
      if (!command || typeof command !== "object" || Array.isArray(command)) {
        throw new Error("command object is required");
      }
      await this.enforcePolicy(request, evaluateCommand(command as Record<string, unknown>, this.policy));
      this.subscribeToSession(request.workerId, sessionId);
      return this.runtime.sendCommand(sessionId, command as Record<string, unknown>);
    },

    get_state: async (request) => {
      const sessionId = request.sessionId ?? requireString(request.payload?.sessionId, "sessionId");
      return this.runtime.getState(sessionId);
    },

    list_sessions: async () => {
      return listAllSessions();
    },

    get_session: async (request) => {
      const sessionId = request.sessionId ?? requireString(request.payload?.sessionId, "sessionId");
      const filePath = await getSessionFileOrThrow(sessionId);
      const { SessionManager } = await loadPiCodingAgent();
      const sm = SessionManager.open(filePath);
      const entries = sm.getEntries() as never;
      const leafId = sm.getLeafId();
      const context = await buildSessionContext(entries, leafId);
      const header = sm.getHeader();
      const modified = statSync(filePath).mtime.toISOString();
      return {
        sessionId,
        filePath,
        info: header ? {
          path: filePath,
          id: header.id,
          cwd: header.cwd ?? "",
          name: sm.getSessionName(),
          created: header.timestamp,
          modified,
          messageCount: context.messages.length,
          firstMessage: context.messages.find((m) => m.role === "user")?.content ?? "(no messages)",
        } : null,
        tree: sm.getTree(),
        leafId,
        context,
      };
    },

    get_context: async (request) => {
      const sessionId = request.sessionId ?? requireString(request.payload?.sessionId, "sessionId");
      const leafId = optionalString(request.payload?.leafId);
      const filePath = await getSessionFileOrThrow(sessionId);
      const { SessionManager } = await loadPiCodingAgent();
      const sm = SessionManager.open(filePath);
      const entries = sm.getEntries() as never;
      return { context: await buildSessionContext(entries, leafId) };
    },

    list_files: async (request) => {
      const dirPath = requireString(request.payload?.path, "path");
      await this.enforcePolicy(request, evaluateCwd(dirPath, this.policy));
      const stat = statSync(dirPath);
      if (!stat.isDirectory()) throw new Error(`Not a directory: ${dirPath}`);
      const entries = readdirSync(dirPath)
        .filter((name) => !IGNORED_NAMES.has(name))
        .map((name) => {
          const full = join(dirPath, name);
          try {
            const s = statSync(full);
            return {
              name,
              isDir: s.isDirectory(),
              size: s.isFile() ? s.size : 0,
              modified: s.mtime.toISOString(),
            };
          } catch {
            return null;
          }
        })
        .filter(Boolean)
        .sort((a, b) => {
          if (a!.isDir !== b!.isDir) return a!.isDir ? -1 : 1;
          return a!.name.localeCompare(b!.name);
        });
      return { entries, path: dirPath };
    },

    read_file: async (request) => {
      const filePath = requireString(request.payload?.path, "path");
      await this.enforcePolicy(request, evaluateCwd(filePath, this.policy));
      const stat = statSync(filePath);
      if (!stat.isFile()) throw new Error(`Not a file: ${filePath}`);
      if (stat.size > TEXT_PREVIEW_MAX_BYTES) throw new Error("File too large for preview (>256KB)");
      return { content: readFileSync(filePath, "utf8"), size: stat.size };
    },

    file_meta: async (request) => {
      const filePath = requireString(request.payload?.path, "path");
      await this.enforcePolicy(request, evaluateCwd(filePath, this.policy));
      const stat = statSync(filePath);
      if (!stat.isFile()) throw new Error(`Not a file: ${filePath}`);
      return { size: stat.size };
    },

    delete_session: async (request) => {
      const sessionId = request.sessionId ?? requireString(request.payload?.sessionId, "sessionId");
      const filePath = await getSessionFileOrThrow(sessionId);
      this.runtime.destroySession(sessionId);
      unlinkSync(filePath);
      invalidateSessionPathCache(sessionId);
      return { ok: true };
    },

    rename_session: async (request) => {
      const sessionId = request.sessionId ?? requireString(request.payload?.sessionId, "sessionId");
      const name = requireString(request.payload?.name, "name");
      const filePath = await getSessionFileOrThrow(sessionId);
      const { SessionManager } = await loadPiCodingAgent();
      SessionManager.open(filePath).appendSessionInfo(name.trim());
      return { ok: true };
    },

    sync_models_config: async () => {
      return this.syncModelsConfig();
    },
  };

  private subscribeToSession(workerId: string, sessionId: string): void {
    if (this.subscriptions.has(sessionId)) return;
    const session = this.runtime.getSession(sessionId);
    if (!session?.isAlive()) return;
    const unsubscribe = session.onEvent((event) => {
      this.onAgentEvent({ workerId, sessionId, event });
    });
    this.subscriptions.set(sessionId, unsubscribe);
  }

  getActiveSessionIds(): string[] {
    return [...this.subscriptions.keys()];
  }

  private async enforcePolicy(request: BridgeCommandRequest, decision: ReturnType<typeof evaluateCommand>): Promise<void> {
    if (decision.action === "allow") return;
    if (decision.action === "deny") throw new Error(decision.reason);

    const approved = await this.requestApproval({
      type: "approval_request",
      protocolVersion: request.protocolVersion,
      approvalId: `${request.requestId}:policy`,
      workerId: request.workerId,
      sessionId: request.sessionId,
      title: "Worker approval required",
      message: decision.reason,
      risk: decision.risk,
    });
    if (!approved) throw new Error(`Approval denied: ${decision.reason}`);
  }
}

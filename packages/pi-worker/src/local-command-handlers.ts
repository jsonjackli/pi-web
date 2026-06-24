import { spawn } from "child_process";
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
type DiagnosticEmitter = (label: string, details: unknown) => void;
const IGNORED_NAMES = new Set(["node_modules", ".git", ".next", "dist", "build", "__pycache__", ".turbo", ".cache", "coverage", ".DS_Store"]);
const TEXT_PREVIEW_MAX_BYTES = 256 * 1024;
const CLI_OUTPUT_MAX_CHARS = 24_000;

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

function runCli(input: { cwd: string; command: string; prompt: string; timeoutMs?: number }): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(input.command, {
      cwd: input.cwd,
      shell: true,
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, PI_EXECUTOR_PROMPT: input.prompt },
    });
    let stdout = "";
    let stderr = "";
    const timeout = setTimeout(() => {
      child.kill("SIGTERM");
      reject(new Error("CLI adapter timed out."));
    }, input.timeoutMs ?? 4 * 60 * 60 * 1000);

    child.stdout.on("data", (chunk) => {
      stdout = compactCliOutput(`${stdout}${chunk.toString()}`);
    });
    child.stderr.on("data", (chunk) => {
      stderr = compactCliOutput(`${stderr}${chunk.toString()}`);
    });
    child.on("error", (error) => {
      clearTimeout(timeout);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timeout);
      resolve({ exitCode: code ?? 1, stdout, stderr });
    });
    child.stdin.write(input.prompt);
    child.stdin.end();
  });
}

function compactCliOutput(value: string): string {
  if (value.length <= CLI_OUTPUT_MAX_CHARS) return value;
  return `${value.slice(0, CLI_OUTPUT_MAX_CHARS)}\n...[truncated]...`;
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
    private readonly emitDiagnostic: DiagnosticEmitter = () => undefined,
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
      await this.emitSessionContextLoaded("start_session", realSessionId, session.sessionFile);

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
      if (shouldLogContextForCommand(command as Record<string, unknown>)) {
        await this.emitSessionContextLoaded("before_command", sessionId, undefined, command as Record<string, unknown>, request);
      }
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

    run_cli: async (request) => {
      const payload = request.payload ?? {};
      const cwd = requireString(payload.cwd, "cwd");
      const command = requireString(payload.command, "command");
      const prompt = requireString(payload.prompt, "prompt");
      const timeoutMs = typeof payload.timeoutMs === "number" ? payload.timeoutMs : undefined;
      const workspaceId = optionalString(payload.workspaceId);
      const workspace = this.policy.workspaces?.find((item) => workspaceId ? item.workspaceId === workspaceId : item.cwd === cwd);
      if (this.policy.workspaces && this.policy.workspaces.length > 0 && !workspace) {
        throw new Error(`Workspace is not registered on this worker: ${workspaceId ?? cwd}`);
      }
      if (!existsSync(cwd)) throw new Error(`Directory does not exist: ${cwd}`);
      await this.enforcePolicy(request, evaluateCwd(cwd, this.policy));
      return runCli({ cwd, command, prompt, timeoutMs });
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

  private async emitSessionContextLoaded(
    reason: "start_session" | "before_command",
    sessionId: string,
    sessionFile?: string,
    command?: Record<string, unknown>,
    request?: BridgeCommandRequest,
  ): Promise<void> {
    try {
      const filePath = sessionFile || await resolveSessionPath(sessionId);
      const summary = filePath ? await readSessionContextSummary(filePath) : null;
      const state = await this.runtime.getState(sessionId).catch(() => null);
      const agentState = state?.state && typeof state.state === "object" ? state.state as Record<string, unknown> : {};
      this.emitDiagnostic("session_history_loaded", {
        reason,
        requestId: request?.requestId,
        workerId: request?.workerId,
        turnId: typeof command?.turnId === "string" ? command.turnId : undefined,
        sessionId,
        sessionFile: filePath,
        cwd: summary?.cwd,
        leafId: summary?.leafId,
        historyEntryCount: summary?.entryCount,
        historyMessageCount: summary?.messageCount,
        historyTail: summary?.historyTail,
        model: summary?.model ?? agentState.model,
        thinkingLevel: summary?.thinkingLevel ?? agentState.thinkingLevel,
        contextUsage: agentState.contextUsage ?? null,
        isStreaming: agentState.isStreaming,
        nextCommand: command ? summarizeNextCommand(command) : undefined,
      });
    } catch (error) {
      this.emitDiagnostic("session_history_loaded", {
        reason,
        requestId: request?.requestId,
        workerId: request?.workerId,
        turnId: typeof command?.turnId === "string" ? command.turnId : undefined,
        sessionId,
        error: error instanceof Error ? error.message : String(error),
        nextCommand: command ? summarizeNextCommand(command) : undefined,
      });
    }
  }
}

async function readSessionContextSummary(filePath: string): Promise<{
  cwd?: string;
  leafId: string | null;
  entryCount: number;
  messageCount: number;
  historyTail: Array<Record<string, unknown>>;
  thinkingLevel?: string;
  model?: unknown;
}> {
  const { SessionManager } = await loadPiCodingAgent();
  const sm = SessionManager.open(filePath);
  const entries = sm.getEntries() as never;
  const leafId = sm.getLeafId();
  const context = await buildSessionContext(entries, leafId);
  return {
    cwd: sm.getHeader()?.cwd,
    leafId,
    entryCount: (entries as unknown[]).length,
    messageCount: context.messages.length,
    historyTail: summarizeHistoryTail(context.messages as unknown[]),
    thinkingLevel: context.thinkingLevel,
    model: context.model,
  };
}

function shouldLogContextForCommand(command: Record<string, unknown>): boolean {
  return command.type === "prompt" || command.type === "steer" || command.type === "follow_up";
}

function summarizeNextCommand(command: Record<string, unknown>): Record<string, unknown> {
  const message = typeof command.message === "string" ? command.message : undefined;
  return {
    type: command.type,
    messageChars: message?.length,
    hasImages: Array.isArray(command.images) && command.images.length > 0,
  };
}

function summarizeHistoryTail(messages: unknown[]): Array<Record<string, unknown>> {
  return messages.slice(-3).map((message) => {
    const record = isRecord(message) ? message : {};
    const content = record.content;
    const text = extractText(content);
    const toolCalls = extractToolCalls(content);
    return {
      role: record.role,
      text: text ? preview(text, 120) : undefined,
      textChars: text ? text.length : undefined,
      toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
      isError: record.isError === true ? true : undefined,
    };
  });
}

function extractText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((block) => {
      if (!isRecord(block)) return "";
      if (typeof block.text === "string") return block.text;
      if (typeof block.content === "string" && (block.type === "text" || block.type === "thinking")) return block.content;
      return "";
    })
    .filter(Boolean)
    .join("\n");
}

function extractToolCalls(content: unknown): string[] {
  if (!Array.isArray(content)) return [];
  return content
    .map((block) => {
      if (!isRecord(block) || block.type !== "toolCall") return "";
      return typeof block.toolName === "string" ? block.toolName : typeof block.name === "string" ? block.name : "";
    })
    .filter(Boolean)
    .slice(0, 5);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function preview(value: string, max = 200): string {
  return value.length > max ? `${value.slice(0, max)}...` : value;
}

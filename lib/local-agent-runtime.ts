import { readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "fs";
import { join } from "path";
import { getRpcSession, startRpcSession } from "./rpc-manager";
import { buildSessionContext, invalidateSessionPathCache, listAllSessions, resolveSessionPath } from "./session-reader";
import { loadPiCodingAgent } from "./pi-coding-agent-loader";
import type { AgentRuntime, RuntimeAgentEvent, RuntimeSessionData, RuntimeSessionHandle, StartSessionInput, StartSessionResult } from "./agent-runtime";
import type { SessionInfo } from "./types";

export class LocalAgentRuntime implements AgentRuntime {
  getSession(sessionId: string): RuntimeSessionHandle | undefined {
    return getRpcSession(sessionId);
  }

  startSession(input: StartSessionInput): Promise<StartSessionResult> {
    return startRpcSession(input.sessionId, input.sessionFile, input.cwd, input.toolNames);
  }

  async ensureSession(sessionId: string): Promise<RuntimeSessionHandle | null> {
    const existing = this.getSession(sessionId);
    if (existing?.isAlive()) return existing;

    const filePath = await resolveSessionPath(sessionId);
    if (!filePath) return null;

    const { SessionManager } = await loadPiCodingAgent();
    const cwd = SessionManager.open(filePath).getHeader()?.cwd ?? process.cwd();
    const { session } = await this.startSession({ sessionId, sessionFile: filePath, cwd });
    return session;
  }

  async sendCommand(sessionId: string, command: Record<string, unknown>): Promise<unknown> {
    const session = await this.ensureSession(sessionId);
    if (!session) {
      const err = new Error("Session not found");
      (err as Error & { status?: number }).status = 404;
      throw err;
    }
    return session.send(command);
  }

  async getState(sessionId: string): Promise<{ running: boolean; state?: unknown }> {
    const session = this.getSession(sessionId);
    if (!session || !session.isAlive()) return { running: false };
    const state = await session.send({ type: "get_state" });
    return { running: true, state };
  }

  async subscribe(sessionId: string, listener: (event: RuntimeAgentEvent) => void): Promise<(() => void) | null> {
    const session = await this.ensureSession(sessionId);
    if (!session) return null;
    return session.onEvent(listener);
  }

  listSessions(): Promise<SessionInfo[]> {
    return listAllSessions();
  }

  async getSessionData(sessionId: string, options: { includeState?: boolean } = {}): Promise<RuntimeSessionData | null> {
    const filePath = await resolveSessionPath(sessionId);
    if (!filePath) return null;

    const { SessionManager } = await loadPiCodingAgent();
    const sm = SessionManager.open(filePath);
    const entries = sm.getEntries() as never;
    const tree = sm.getTree() as unknown as RuntimeSessionData["tree"];
    const leafId = sm.getLeafId();
    const context = await buildSessionContext(entries, leafId);

    const header = sm.getHeader();
    let modified = header?.timestamp ?? new Date().toISOString();
    try { modified = statSync(filePath).mtime.toISOString(); } catch { /* use header timestamp */ }
    const allSessions = await listAllSessions();
    const parentSessionId = allSessions.find((s) => s.id === sessionId)?.parentSessionId;
    const info = header ? {
      path: filePath,
      id: header.id,
      cwd: header.cwd ?? "",
      name: sm.getSessionName(),
      created: header.timestamp,
      modified,
      messageCount: context.messages.length,
      firstMessage: getFirstMessage(context.messages),
      parentSessionId,
    } : null;

    const agentState = options.includeState ? await this.getState(sessionId) : undefined;
    return {
      sessionId,
      filePath,
      info,
      tree,
      leafId,
      context,
      ...(agentState !== undefined ? { agentState } : {}),
    };
  }

  async getSessionContext(sessionId: string, leafId?: string | null) {
    const filePath = await resolveSessionPath(sessionId);
    if (!filePath) return null;
    const { SessionManager } = await loadPiCodingAgent();
    const sm = SessionManager.open(filePath);
    return { context: await buildSessionContext(sm.getEntries() as never, leafId) };
  }

  async renameSession(sessionId: string, name: string): Promise<void> {
    const filePath = await resolveSessionPath(sessionId);
    if (!filePath) {
      const err = new Error("Session not found");
      (err as Error & { status?: number }).status = 404;
      throw err;
    }
    const { SessionManager } = await loadPiCodingAgent();
    SessionManager.open(filePath).appendSessionInfo(name.trim());
  }

  async deleteSession(sessionId: string): Promise<void> {
    const filePath = await resolveSessionPath(sessionId);
    if (!filePath) {
      const err = new Error("Session not found");
      (err as Error & { status?: number }).status = 404;
      throw err;
    }

    const firstLine = readFileSync(filePath, "utf8").split("\n")[0];
    let parentSessionPath: string | undefined;
    try {
      const header = JSON.parse(firstLine) as { type?: string; parentSession?: string };
      if (header.type === "session") parentSessionPath = header.parentSession;
    } catch { /* ignore */ }

    const dir = filePath.replace(/\\/g, "/").split("/").slice(0, -1).join("/");
    try {
      const files = readdirSync(dir).filter((f) => f.endsWith(".jsonl") && join(dir, f) !== filePath);
      for (const file of files) {
        const childPath = join(dir, file);
        try {
          const content = readFileSync(childPath, "utf8");
          const lines = content.split("\n");
          const header = JSON.parse(lines[0]) as { type?: string; parentSession?: string };
          if (header.type === "session" && header.parentSession === filePath) {
            header.parentSession = parentSessionPath;
            lines[0] = JSON.stringify(header);
            writeFileSync(childPath, lines.join("\n"));
          }
        } catch { /* skip malformed */ }
      }
    } catch { /* skip if dir unreadable */ }

    this.destroySession(sessionId);
    unlinkSync(filePath);
    invalidateSessionPathCache(sessionId);
  }

  destroySession(sessionId: string): void {
    this.getSession(sessionId)?.destroy();
  }
}

function getFirstMessage(messages: RuntimeSessionData["context"]["messages"]): string {
  const msg = messages.find((m) => m.role === "user");
  if (!msg) return "(no messages)";
  const content = msg.content;
  if (typeof content === "string") return content || "(no messages)";
  const text = Array.isArray(content) ? content.find((block) => block.type === "text")?.text : undefined;
  return text || "(no messages)";
}

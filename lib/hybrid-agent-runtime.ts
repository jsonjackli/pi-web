import type { AgentRuntime, RuntimeAgentEvent, RuntimeSessionData, RuntimeSessionHandle, StartSessionInput, StartSessionResult } from "./agent-runtime";
import { LocalAgentRuntime } from "./local-agent-runtime";
import { RemoteWorkerRuntime } from "./remote-worker-runtime";
import type { SessionContext, SessionInfo } from "./types";

export class HybridAgentRuntime implements AgentRuntime {
  constructor(
    private readonly local = new LocalAgentRuntime(),
    private readonly remote = new RemoteWorkerRuntime(),
  ) {}

  getSession(sessionId: string): RuntimeSessionHandle | undefined {
    return this.remote.getSession(sessionId) ?? this.local.getSession(sessionId);
  }

  startSession(input: StartSessionInput): Promise<StartSessionResult> {
    return this.remoteWorkerAvailable() ? this.remote.startSession(input) : this.local.startSession(input);
  }

  ensureSession(sessionId: string): Promise<RuntimeSessionHandle | null> {
    if (this.remote.getSession(sessionId)) return this.remote.ensureSession(sessionId);
    return this.local.ensureSession(sessionId);
  }

  sendCommand(sessionId: string, command: Record<string, unknown>): Promise<unknown> {
    return this.remote.getSession(sessionId)
      ? this.remote.sendCommand(sessionId, command)
      : this.local.sendCommand(sessionId, command);
  }

  getState(sessionId: string): Promise<{ running: boolean; state?: unknown }> {
    return this.remote.getSession(sessionId)
      ? this.remote.getState(sessionId)
      : this.local.getState(sessionId);
  }

  subscribe(sessionId: string, listener: (event: RuntimeAgentEvent) => void): Promise<(() => void) | null> {
    return this.remote.getSession(sessionId)
      ? this.remote.subscribe(sessionId, listener)
      : this.local.subscribe(sessionId, listener);
  }

  async listSessions(): Promise<SessionInfo[]> {
    const localSessions = await this.local.listSessions();
    if (!this.remoteWorkerAvailable()) return localSessions;
    const remoteSessions = await this.remote.listSessions().catch(() => []);
    const seen = new Set(localSessions.map((session) => session.id));
    return [...remoteSessions.filter((session) => !seen.has(session.id)), ...localSessions];
  }

  getSessionData(sessionId: string, options?: { includeState?: boolean }): Promise<RuntimeSessionData | null> {
    return this.remote.getSession(sessionId)
      ? this.remote.getSessionData(sessionId, options)
      : this.local.getSessionData(sessionId, options);
  }

  getSessionContext(sessionId: string, leafId?: string | null): Promise<{ context: SessionContext } | null> {
    return this.remote.getSession(sessionId)
      ? this.remote.getSessionContext(sessionId, leafId)
      : this.local.getSessionContext(sessionId, leafId);
  }

  renameSession(sessionId: string, name: string): Promise<void> {
    return this.remote.getSession(sessionId)
      ? this.remote.renameSession(sessionId, name)
      : this.local.renameSession(sessionId, name);
  }

  deleteSession(sessionId: string): Promise<void> {
    return this.remote.getSession(sessionId)
      ? this.remote.deleteSession(sessionId)
      : this.local.deleteSession(sessionId);
  }

  destroySession(sessionId: string): void {
    if (this.remote.getSession(sessionId)) this.remote.destroySession(sessionId);
    else this.local.destroySession(sessionId);
  }

  private remoteWorkerAvailable(): boolean {
    return this.remote.workerCount() > 0;
  }
}


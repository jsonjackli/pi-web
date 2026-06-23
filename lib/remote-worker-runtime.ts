import type { AgentRuntime, RuntimeAgentEvent, RuntimeSessionHandle, StartSessionInput, StartSessionResult } from "./agent-runtime";
import type { SessionContext, SessionInfo } from "./types";
import { getBridgeBroker } from "./bridge/broker-provider";
import type { BridgeBroker } from "./bridge/broker";

interface StartSessionResponse {
  sessionId?: string;
  sessionFile?: string;
}

class RemoteSessionHandle implements RuntimeSessionHandle {
  constructor(
    private readonly broker: BridgeBroker,
    public readonly sessionId: string,
    public readonly sessionFile: string = "",
  ) {}

  isAlive(): boolean {
    return Boolean(this.broker.sessions.get(this.sessionId));
  }

  send(command: Record<string, unknown>): Promise<unknown> {
    return this.broker.sendCommand({
      sessionId: this.sessionId,
      name: "send_command",
      payload: { command, idempotencyKey: getCommandIdempotencyKey(command) },
    });
  }

  onEvent(listener: (event: RuntimeAgentEvent) => void): () => void {
    return this.broker.subscribe(this.sessionId, listener);
  }

  destroy(): void {
    void this.broker.sendCommand({
      sessionId: this.sessionId,
      name: "delete_session",
      payload: { sessionId: this.sessionId },
    }).catch(() => {});
  }
}

export class RemoteWorkerRuntime implements AgentRuntime {
  constructor(private readonly broker = getBridgeBroker()) {}

  getSession(sessionId: string): RuntimeSessionHandle | undefined {
    const route = this.broker.sessions.get(sessionId);
    if (!route) return undefined;
    return new RemoteSessionHandle(this.broker, sessionId, route.sessionFile ?? "");
  }

  async startSession(input: StartSessionInput): Promise<StartSessionResult> {
    const { worker, workspaceId } = this.selectWorker(input);
    const data = await this.broker.sendCommand({
      workerId: worker.workerId,
      name: "start_session",
      payload: {
        sessionId: input.sessionId,
        sessionFile: input.sessionFile,
        cwd: input.cwd,
        workspaceId,
        model: input.model,
        toolNames: input.toolNames,
      },
      idempotencyKey: `start:${input.sessionId}:${worker.workerId}:${workspaceId ?? ""}:${input.cwd}:${input.sessionFile}`,
    }) as StartSessionResponse;

    const realSessionId = data.sessionId;
    if (!realSessionId) throw new Error("Worker did not return a sessionId");
    this.broker.sessions.bind({
      sessionId: realSessionId,
      workerId: worker.workerId,
      workspaceId,
      cwd: input.cwd,
      sessionFile: data.sessionFile,
      model: input.model,
    });

    return {
      session: new RemoteSessionHandle(this.broker, realSessionId, data.sessionFile ?? ""),
      realSessionId,
    };
  }

  async ensureSession(sessionId: string): Promise<RuntimeSessionHandle | null> {
    return this.getSession(sessionId) ?? null;
  }

  async sendCommand(sessionId: string, command: Record<string, unknown>): Promise<unknown> {
    const session = await this.ensureSession(sessionId);
    if (!session) {
      const err = new Error(`No worker route for session: ${sessionId}`);
      (err as Error & { status?: number }).status = 404;
      throw err;
    }
    const result = await session.send(command);
    const maybeFork = result as { newSessionId?: unknown } | null | undefined;
    if (typeof maybeFork?.newSessionId === "string") {
      const route = this.broker.sessions.get(sessionId);
      if (route) {
        this.broker.sessions.bind({
          sessionId: maybeFork.newSessionId,
          workerId: route.workerId,
          workspaceId: route.workspaceId,
          cwd: route.cwd,
          model: route.model,
        });
      }
    }
    return result;
  }

  async getState(sessionId: string): Promise<{ running: boolean; state?: unknown }> {
    const session = await this.ensureSession(sessionId);
    if (!session) return { running: false };
    const state = await this.broker.sendCommand({
      sessionId,
      name: "get_state",
      payload: { sessionId },
      idempotencyKey: `state:${sessionId}`,
    });
    return { running: true, state };
  }

  async subscribe(sessionId: string, listener: (event: RuntimeAgentEvent) => void): Promise<(() => void) | null> {
    const session = await this.ensureSession(sessionId);
    if (!session) return null;
    return session.onEvent(listener);
  }

  async listSessions(): Promise<SessionInfo[]> {
    if (this.workerCount() === 0) return [];
    const { worker } = this.selectWorker();
    const sessions = await this.broker.sendCommand({
      workerId: worker.workerId,
      name: "list_sessions",
      idempotencyKey: "list_sessions",
    }) as SessionInfo[];
    for (const session of sessions) {
      this.broker.sessions.bind({
        sessionId: session.id,
        workerId: worker.workerId,
        workspaceId: worker.workspaces.find((workspace) => workspace.cwd === session.cwd)?.workspaceId,
        cwd: session.cwd,
        sessionFile: session.path,
      });
    }
    return sessions;
  }

  async getSessionData(sessionId: string, options: { includeState?: boolean } = {}) {
    const data = await this.broker.sendCommand({
      sessionId,
      name: "get_session",
      payload: { sessionId },
    }) as Awaited<ReturnType<AgentRuntime["getSessionData"]>>;
    if (data && options.includeState) {
      data.agentState = await this.getState(sessionId);
    }
    return data;
  }

  async getSessionContext(sessionId: string, leafId?: string | null): Promise<{ context: SessionContext } | null> {
    return await this.broker.sendCommand({
      sessionId,
      name: "get_context",
      payload: { sessionId, leafId },
    }) as { context: SessionContext };
  }

  async renameSession(sessionId: string, name: string): Promise<void> {
    await this.broker.sendCommand({
      sessionId,
      name: "rename_session",
      payload: { sessionId, name },
    });
  }

  async deleteSession(sessionId: string): Promise<void> {
    await this.broker.sendCommand({
      sessionId,
      name: "delete_session",
      payload: { sessionId },
    });
    this.broker.sessions.unbind(sessionId);
  }

  destroySession(sessionId: string): void {
    this.getSession(sessionId)?.destroy();
    this.broker.sessions.unbind(sessionId);
  }

  private selectWorker(input?: StartSessionInput) {
    const workers = this.broker.onlineWorkers()
      .sort((a, b) => b.lastSeenAt - a.lastSeenAt || b.connectedAt - a.connectedAt)[0];
    if (!workers) throw new Error("No local worker is online");

    if (input?.workerId) {
      const worker = this.broker.workers.get(input.workerId);
      if (!worker) throw new Error(`Worker offline: ${input.workerId}`);
      const workspace = input.workspaceId
        ? worker.workspaces.find((item) => item.workspaceId === input.workspaceId && item.enabled !== false)
        : worker.workspaces.find((item) => item.cwd === input.cwd && item.enabled !== false);
      if (input.workspaceId && !workspace) throw new Error(`Workspace not found on worker: ${input.workspaceId}`);
      return { worker, workspaceId: workspace?.workspaceId ?? input.workspaceId };
    }

    if (input?.cwd) {
      for (const worker of this.broker.onlineWorkers().sort((a, b) => b.lastSeenAt - a.lastSeenAt || b.connectedAt - a.connectedAt)) {
        const workspace = worker.workspaces.find((item) => item.cwd === input.cwd && item.enabled !== false);
        if (workspace) return { worker, workspaceId: workspace.workspaceId };
      }
    }

    return { worker: workers, workspaceId: workers.workspaces[0]?.workspaceId };
  }

  workerCount(): number {
    return this.broker.onlineWorkers().length;
  }
}

function getCommandIdempotencyKey(command: Record<string, unknown>): string | undefined {
  if (typeof command.idempotencyKey === "string" && command.idempotencyKey) return command.idempotencyKey;
  if (typeof command.type !== "string") return undefined;
  if (command.type === "abort") return "abort";
  if (command.type === "get_state") return "get_state";
  return undefined;
}

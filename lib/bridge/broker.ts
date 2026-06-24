import { randomUUID } from "crypto";
import { BridgeApprovalStore } from "./approval-store";
import { BridgeEventBus } from "./event-bus";
import { getBridgePersistentStore } from "./persistent-store";
import { BridgeSessionRouter } from "./session-router";
import { BRIDGE_PROTOCOL_VERSION, type BridgeAgentEvent, type BridgeApprovalRequest, type BridgeCommandRequest, type BridgeCommandResponse, type BridgeMessage, type BridgeRequestName, type WorkerHeartbeatMessage, type WorkerHelloMessage, type WorkerReadyMessage } from "./protocol";
import { BridgeWorkerRegistry, type BridgeWorkerRecord, type BridgeWorkerTransport } from "./worker-registry";

export interface BridgeBrokerOptions {
  commandTimeoutMs?: number;
  createWorkerId?: () => string;
  now?: () => number;
}

export interface BridgeBrokerDiagnostics {
    workers: Array<{
      workerId: string;
      workerName?: string;
      platform: string;
      cwd?: string;
      workspaces: BridgeWorkerRecord["workspaces"];
      capabilities: BridgeWorkerRecord["capabilities"];
      defaultAgent: BridgeWorkerRecord["defaultAgent"];
      version?: string;
    protocolVersion: number;
    connectedAt: number;
    lastSeenAt: number;
    activeSessionIds: string[];
  }>;
  routes: ReturnType<BridgeSessionRouter["list"]>;
  pendingRequests: number;
  queuedCommandKeys: number;
  eventListeners: number;
}

interface PendingRequest {
  workerId: string;
  sessionId?: string;
  name: BridgeRequestName;
  sentAt: number;
  resolve: (value: unknown) => void;
  reject: (reason?: unknown) => void;
  timeout: ReturnType<typeof setTimeout>;
}

export class BridgeCommandError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly details: Record<string, unknown> = {},
  ) {
    super(`${code}: ${message}`);
    this.name = "BridgeCommandError";
  }
}

export class BridgeBroker {
  readonly workers = new BridgeWorkerRegistry();
  readonly sessions = new BridgeSessionRouter();
  readonly events = new BridgeEventBus();
  readonly approvals = new BridgeApprovalStore();

  private readonly pending = new Map<string, PendingRequest>();
  private readonly commandQueues = new Map<string, Promise<unknown>>();
  private readonly idempotency = new Map<string, Promise<unknown>>();
  private readonly rateWindows = new Map<string, { startedAt: number; count: number }>();
  private readonly commandTimeoutMs: number;
  private readonly createWorkerId: () => string;

  constructor(options: BridgeBrokerOptions = {}) {
    this.commandTimeoutMs = options.commandTimeoutMs ?? 30_000;
    this.createWorkerId = options.createWorkerId ?? (() => randomUUID());
  }

  registerWorker(hello: WorkerHelloMessage, transport: BridgeWorkerTransport, options: { workerSecret?: string } = {}): BridgeWorkerRecord {
    this.assertProtocol(hello.protocolVersion);
    const workerId = hello.workerId || this.createWorkerId();
    const record = this.workers.register(hello, transport, workerId);
    getBridgePersistentStore().appendAudit({
      type: "worker_registered",
      workerId,
      message: hello.workerName ?? hello.platform,
      details: { platform: hello.platform, cwd: hello.cwd, workspaces: hello.workspaces, capabilities: hello.capabilities, defaultAgent: hello.defaultAgent, version: hello.version },
    });
    const ready: WorkerReadyMessage = {
      type: "worker_ready",
      protocolVersion: BRIDGE_PROTOCOL_VERSION,
      workerId,
      workerSecret: options.workerSecret,
    };
    void transport.send(JSON.stringify(ready));
    const reconcileTimer = setTimeout(() => {
      void this.reconcileWorkerSessions(workerId).catch((error) => {
        getBridgePersistentStore().appendAudit({
          type: "worker_reconcile_failed",
          workerId,
          message: error instanceof Error ? error.message : String(error),
        });
      });
    }, 0);
    reconcileTimer.unref?.();
    return record;
  }

  unregisterWorker(workerId: string): void {
    this.workers.unregister(workerId);
    this.sessions.unbindWorker(workerId);
    getBridgePersistentStore().appendAudit({ type: "worker_unregistered", workerId });
    for (const [requestId, request] of this.pending.entries()) {
      if (request.workerId !== workerId) continue;
      clearTimeout(request.timeout);
      request.reject(new BridgeCommandError("WORKER_OFFLINE", `Worker offline: ${workerId}`, {
        workerId,
        sessionId: request.sessionId,
        name: request.name,
        requestId,
      }));
      this.pending.delete(requestId);
    }
  }

  async sendCommand(input: {
    workerId?: string;
    sessionId?: string;
    name: BridgeRequestName;
    payload?: Record<string, unknown>;
    timeoutMs?: number;
    idempotencyKey?: string;
  }): Promise<unknown> {
    this.pruneStaleWorkers();
    const route = input.sessionId ? this.sessions.get(input.sessionId) : undefined;
    const workerId = input.workerId ?? route?.workerId;
    if (!workerId) {
      throw new BridgeCommandError("SESSION_ROUTE_MISSING", "No worker route for command", {
        sessionId: input.sessionId,
        name: input.name,
      });
    }

    const worker = this.workers.get(workerId);
    if (!worker) {
      if (route) this.sessions.unbind(input.sessionId!);
      throw new BridgeCommandError(route ? "SESSION_ROUTE_STALE" : "WORKER_OFFLINE", `Worker offline: ${workerId}`, {
        workerId,
        sessionId: input.sessionId,
        name: input.name,
      });
    }
    this.assertRateLimit(workerId);

    if (shouldBypassSessionQueue(input)) {
      return this.sendCommandNow({
        workerId,
        sessionId: input.sessionId,
        name: input.name,
        payload: input.payload,
        timeoutMs: input.timeoutMs,
      });
    }

    const idempotencyKey = input.idempotencyKey ?? getIdempotencyKey(input.payload);
    if (idempotencyKey) {
      const key = `${workerId}:${input.sessionId ?? ""}:${input.name}:${idempotencyKey}`;
      const existing = this.idempotency.get(key);
      if (existing) return existing;
      const promise = this.enqueueCommand(input, workerId);
      this.idempotency.set(key, promise);
      promise.finally(() => {
        const cleanupTimer = setTimeout(() => this.idempotency.delete(key), 60_000);
        cleanupTimer.unref?.();
      }).catch(() => {});
      return promise;
    }

    return this.enqueueCommand(input, workerId);
  }

  private enqueueCommand(input: {
    workerId?: string;
    sessionId?: string;
    name: BridgeRequestName;
    payload?: Record<string, unknown>;
    timeoutMs?: number;
    idempotencyKey?: string;
  }, workerId: string): Promise<unknown> {

    const queueKey = input.sessionId ? `session:${input.sessionId}` : `worker:${workerId}`;
    const previous = this.commandQueues.get(queueKey) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(() => this.sendCommandNow({
      workerId,
      sessionId: input.sessionId,
      name: input.name,
      payload: input.payload,
      timeoutMs: input.timeoutMs,
    }));
    this.commandQueues.set(queueKey, next);
    next.finally(() => {
      if (this.commandQueues.get(queueKey) === next) {
        this.commandQueues.delete(queueKey);
      }
    }).catch(() => {});
    return next;
  }

  private async sendCommandNow(input: {
    workerId: string;
    sessionId?: string;
    name: BridgeRequestName;
    payload?: Record<string, unknown>;
    timeoutMs?: number;
  }): Promise<unknown> {
    const worker = this.workers.get(input.workerId);
    if (!worker) throw new BridgeCommandError("WORKER_OFFLINE", `Worker offline: ${input.workerId}`, {
      workerId: input.workerId,
      sessionId: input.sessionId,
      name: input.name,
    });

    const requestId = randomUUID();
    const message: BridgeCommandRequest = {
      type: "command_request",
      protocolVersion: BRIDGE_PROTOCOL_VERSION,
      requestId,
      workerId: input.workerId,
      sessionId: input.sessionId,
      name: input.name,
      payload: input.payload,
    };

    return new Promise((resolve, reject) => {
      const sentAt = Date.now();
      const timeout = setTimeout(() => {
        this.pending.delete(requestId);
        const durationMs = Date.now() - sentAt;
        getBridgePersistentStore().appendAudit({
          type: "bridge_command_timeout",
          workerId: input.workerId,
          sessionId: input.sessionId,
          requestId,
          name: input.name,
          ok: false,
          message: "BRIDGE_COMMAND_TIMEOUT",
          details: { durationMs, timeoutMs: input.timeoutMs ?? this.commandTimeoutMs },
        });
        reject(new BridgeCommandError("BRIDGE_COMMAND_TIMEOUT", `Worker did not respond to ${input.name}`, {
          workerId: input.workerId,
          sessionId: input.sessionId,
          requestId,
          name: input.name,
          durationMs,
        }));
      }, input.timeoutMs ?? this.commandTimeoutMs);

      this.pending.set(requestId, { workerId: input.workerId, sessionId: input.sessionId, name: input.name, sentAt, resolve, reject, timeout });
      getBridgePersistentStore().appendAudit({
        type: "command_sent",
        workerId: input.workerId,
        sessionId: input.sessionId,
        requestId,
        name: input.name,
      });
      Promise.resolve(worker.transport.send(JSON.stringify(message))).catch((error) => {
        clearTimeout(timeout);
        this.pending.delete(requestId);
        reject(error);
      });
    });
  }

  receiveMessage(message: BridgeMessage): void {
    this.assertProtocol(message.protocolVersion);
    switch (message.type) {
      case "command_response":
        this.handleCommandResponse(message);
        break;
      case "agent_event":
        this.handleAgentEvent(message);
        break;
      case "worker_heartbeat":
        this.handleHeartbeat(message);
        break;
      case "approval_request":
        this.handleApprovalRequest(message);
        break;
      case "bridge_error":
        if (message.requestId) {
          this.handleCommandResponse({
            type: "command_response",
            protocolVersion: BRIDGE_PROTOCOL_VERSION,
            requestId: message.requestId,
            ok: false,
            error: message.message,
          });
        }
        break;
      case "worker_hello":
      case "worker_ready":
      case "command_request":
      case "approval_response":
        throw new Error(`Unexpected broker-bound message: ${message.type}`);
    }
  }

  subscribe(sessionId: string, listener: (event: BridgeAgentEvent["event"]) => void): () => void {
    return this.events.subscribe(sessionId, listener);
  }

  onlineWorkers(): BridgeWorkerRecord[] {
    this.pruneStaleWorkers();
    return this.workers.list();
  }

  diagnostics(): BridgeBrokerDiagnostics {
    const workers = this.onlineWorkers();
    return {
      workers: workers.map((worker) => ({
        workerId: worker.workerId,
        workerName: worker.workerName,
        platform: worker.platform,
        cwd: worker.cwd,
        workspaces: worker.workspaces,
        capabilities: worker.capabilities,
        defaultAgent: worker.defaultAgent,
        version: worker.version,
        protocolVersion: worker.protocolVersion,
        connectedAt: worker.connectedAt,
        lastSeenAt: worker.lastSeenAt,
        activeSessionIds: worker.activeSessionIds,
      })),
      routes: this.sessions.list(),
      pendingRequests: this.pending.size,
      queuedCommandKeys: this.commandQueues.size,
      eventListeners: this.events.listenerCount(),
    };
  }

  private handleCommandResponse(message: BridgeCommandResponse): void {
    const pending = this.pending.get(message.requestId);
    if (!pending) return;
    clearTimeout(pending.timeout);
    this.pending.delete(message.requestId);
    if (message.ok) pending.resolve(message.data);
    else pending.reject(new Error(message.error ?? "Bridge command failed"));
    getBridgePersistentStore().appendAudit({
      type: "command_response",
      workerId: pending.workerId,
      requestId: message.requestId,
      ok: message.ok,
      message: message.ok ? "ok" : message.error,
    });
  }

  private handleAgentEvent(message: BridgeAgentEvent): void {
    const existing = this.sessions.get(message.sessionId);
    this.sessions.bind({
      sessionId: message.sessionId,
      workerId: message.workerId,
      workspaceId: existing?.workspaceId,
      cwd: existing?.cwd,
      sessionFile: existing?.sessionFile,
      model: existing?.model,
    });
    this.events.publish(message);
  }

  private handleHeartbeat(message: WorkerHeartbeatMessage): void {
    this.workers.heartbeat(message.workerId, message.activeSessionIds);
    this.workers.updateWorkspaces(message.workerId, message.workspaces);
    this.workers.updateCapabilities(message.workerId, message.capabilities, message.defaultAgent);
    for (const sessionId of message.activeSessionIds ?? []) {
      const existing = this.sessions.get(sessionId);
      this.sessions.bind({
        sessionId,
        workerId: message.workerId,
        workspaceId: existing?.workspaceId,
        cwd: existing?.cwd,
        sessionFile: existing?.sessionFile,
        model: existing?.model,
      });
    }
  }

  async sendApprovalResponse(approvalId: string, approved: boolean): Promise<void> {
    const approval = this.approvals.resolve(approvalId, approved);
    const worker = this.workers.get(approval.workerId);
    if (!worker) throw new Error(`Worker offline: ${approval.workerId}`);
    await worker.transport.send(JSON.stringify({
      type: "approval_response",
      protocolVersion: BRIDGE_PROTOCOL_VERSION,
      approvalId,
      approved,
    }));
  }

  private handleApprovalRequest(message: BridgeApprovalRequest): void {
    this.approvals.add(message);
  }

  private async reconcileWorkerSessions(workerId: string): Promise<void> {
    const worker = this.workers.get(workerId);
    if (!worker) return;
    const sessions = await this.sendCommand({
      workerId,
      name: "list_sessions",
      timeoutMs: 10_000,
      idempotencyKey: `reconcile:${workerId}`,
    }) as Array<{ id: string; cwd?: string; path?: string }>;
    this.sessions.replaceWorkerRoutes(workerId, sessions.map((session) => ({
      sessionId: session.id,
      cwd: session.cwd,
      sessionFile: session.path,
      workspaceId: worker.workspaces.find((workspace) => workspace.cwd === session.cwd)?.workspaceId,
    })));
    getBridgePersistentStore().appendAudit({
      type: "worker_reconciled",
      workerId,
      details: { sessionCount: sessions.length },
    });
  }

  private assertRateLimit(workerId: string): void {
    const now = Date.now();
    const maxPerMinute = Number(process.env.PI_BRIDGE_MAX_COMMANDS_PER_MINUTE ?? 120);
    const window = this.rateWindows.get(workerId);
    if (!window || now - window.startedAt > 60_000) {
      this.rateWindows.set(workerId, { startedAt: now, count: 1 });
      return;
    }
    window.count++;
    if (window.count > maxPerMinute) {
      throw new Error(`Worker command rate limit exceeded: ${workerId}`);
    }
  }

  private assertProtocol(protocolVersion: number): void {
    if (protocolVersion !== BRIDGE_PROTOCOL_VERSION) {
      throw new Error(`Unsupported bridge protocol version: ${protocolVersion}`);
    }
  }

  private pruneStaleWorkers(): void {
    const ttlMs = Number(process.env.PI_BRIDGE_WORKER_TTL_MS ?? 45_000);
    const now = Date.now();
    for (const worker of this.workers.list()) {
      if (now - worker.lastSeenAt <= ttlMs) continue;
      getBridgePersistentStore().appendAudit({
        type: "worker_stale_unregistered",
        workerId: worker.workerId,
        message: `No heartbeat for ${now - worker.lastSeenAt}ms`,
      });
      this.unregisterWorker(worker.workerId);
    }
  }
}

function getIdempotencyKey(payload: Record<string, unknown> | undefined): string | undefined {
  const value = payload?.idempotencyKey;
  return typeof value === "string" && value ? value : undefined;
}

function shouldBypassSessionQueue(input: { name: BridgeRequestName; payload?: Record<string, unknown> }): boolean {
  if (input.name === "get_state") return true;
  if (input.name !== "send_command") return false;
  const command = input.payload?.command;
  if (!command || typeof command !== "object" || Array.isArray(command)) return false;
  const type = (command as { type?: unknown }).type;
  return type === "abort" || type === "abort_compaction" || type === "get_tools" || type === "get_state";
}

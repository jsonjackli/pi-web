import { BRIDGE_PROTOCOL_VERSION, type BridgeApprovalRequest, type BridgeCommandRequest, type BridgeCommandResponse, type BridgeMessage, type WorkerHelloMessage } from "../../../lib/bridge/protocol";
import type { RuntimeAgentEvent } from "../../../lib/agent-runtime";
import type { PiWorkerConfig } from "./config";
import { LocalWorkerCommandHandlers } from "./local-command-handlers";
import { createWorkerPolicy } from "./policy";
import { mkdirSync, writeFileSync } from "fs";
import { dirname } from "path";
import { syncManagedModelProxyConfig } from "./company-model-proxy";

interface PollResponse {
  messages?: string[];
  error?: string;
}

interface ConnectResponse extends PollResponse {
  workerId?: string;
}

function normalizeServerUrl(url: string): string {
  return url.replace(/\/+$/, "");
}

export class PiWorkerPollingClient {
  private workerId: string | undefined;
  private stopped = false;
  private heartbeatTimer: ReturnType<typeof setInterval> | undefined;
  private readonly pendingApprovals = new Map<string, (approved: boolean) => void>();
  private readonly serverUrl: string;
  private readonly handlers: LocalWorkerCommandHandlers;
  private outboundQueue: Promise<void> = Promise.resolve();
  private readonly pendingUpdates = new Map<string, BridgeMessage>();
  private readonly updateTimers = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(private readonly config: PiWorkerConfig) {
    this.serverUrl = normalizeServerUrl(config.serverUrl);
    this.handlers = new LocalWorkerCommandHandlers(
      ({ workerId, sessionId, event }) => {
        void this.sendAgentEvent(workerId, sessionId, event).catch((error) => {
          console.error(error instanceof Error ? error.message : String(error));
        });
      },
      (request) => this.requestApproval(request),
      createWorkerPolicy({
        allowedRoots: config.allowedRoots,
        workspaces: config.workspaces,
        denyPaths: config.denyPaths,
      }),
      () => syncManagedModelProxyConfig(this.serverUrl, this.config.token),
    );
  }

  connect(): void {
    this.stopped = false;
    void this.runLoop();
  }

  close(): void {
    this.stopped = true;
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = undefined;
    }
    if (this.workerId) {
      void this.postJson("/api/bridge/disconnect", {
        workerId: this.workerId,
        token: this.config.token,
      }).catch(() => undefined);
    }
  }

  private async runLoop(): Promise<void> {
    while (!this.stopped) {
      try {
        await this.connectOnce();
        await this.pollLoop();
      } catch (error) {
        console.error(error instanceof Error ? error.message : String(error));
      } finally {
        if (this.heartbeatTimer) {
          clearInterval(this.heartbeatTimer);
          this.heartbeatTimer = undefined;
        }
      }

      if (!this.config.reconnect || this.stopped) break;
      await sleep(this.config.reconnectDelayMs);
    }
  }

  private async connectOnce(): Promise<void> {
    const hello: WorkerHelloMessage = {
      type: "worker_hello",
      protocolVersion: BRIDGE_PROTOCOL_VERSION,
      workerId: this.config.workerId ?? this.workerId,
      workerName: this.config.workerName,
      token: this.config.token,
      platform: `${process.platform}-${process.arch}`,
      cwd: this.config.cwd,
      workspaces: this.config.workspaces,
      version: process.env.npm_package_version,
    };

    const response = await this.postJson<ConnectResponse>("/api/bridge/connect", hello);
    if (response.error) throw new Error(response.error);
    if (!response.workerId) throw new Error("Bridge did not return a worker id");
    this.workerId = response.workerId;
    this.debug("connected", {
      workerId: this.workerId,
      serverUrl: this.serverUrl,
      cwd: this.config.cwd,
      workspaces: this.config.workspaces,
    });
    for (const raw of response.messages ?? []) {
      await this.handleRawMessage(raw);
    }
    this.startHeartbeat();
  }

  private async pollLoop(): Promise<void> {
    while (!this.stopped && this.workerId) {
      const response = await this.postJson<PollResponse>("/api/bridge/poll", {
        workerId: this.workerId,
        token: this.config.token,
        timeoutMs: 25_000,
      });
      if (response.error) throw new Error(response.error);
      for (const raw of response.messages ?? []) {
        await this.handleRawMessage(raw);
      }
    }
  }

  private async handleRawMessage(raw: string): Promise<void> {
    const message = JSON.parse(raw) as BridgeMessage;
    if (message.protocolVersion !== BRIDGE_PROTOCOL_VERSION) {
      throw new Error(`Unsupported bridge protocol version: ${message.protocolVersion}`);
    }

    switch (message.type) {
      case "worker_ready":
        this.workerId = message.workerId;
        this.debug("worker_ready", {
          workerId: message.workerId,
          receivedWorkerSecret: Boolean(message.workerSecret),
        });
        if (message.workerSecret) {
          this.config.token = message.workerSecret;
          if (this.config.secretFile) {
            mkdirSync(dirname(this.config.secretFile), { recursive: true });
            writeFileSync(this.config.secretFile, message.workerSecret, "utf8");
          }
          await syncManagedModelProxyConfig(this.serverUrl, message.workerSecret).catch((error) => {
            console.error(error instanceof Error ? error.message : String(error));
          });
        }
        this.startHeartbeat();
        break;
      case "command_request":
        await this.handleCommand(message);
        break;
      case "worker_hello":
      case "worker_heartbeat":
      case "command_response":
      case "agent_event":
      case "bridge_error":
      case "approval_request":
        break;
      case "approval_response":
        this.pendingApprovals.get(message.approvalId)?.(message.approved);
        this.pendingApprovals.delete(message.approvalId);
        break;
    }
  }

  private async handleCommand(request: BridgeCommandRequest): Promise<void> {
    const startedAt = Date.now();
    this.debug("command_request", {
      requestId: request.requestId,
      sessionId: request.sessionId,
      name: request.name,
      payload: summarizeValue(request.payload),
    });
    try {
      const data = await this.handlers.handle(request);
      this.debug("command_response", {
        requestId: request.requestId,
        sessionId: request.sessionId,
        name: request.name,
        ok: true,
        durationMs: Date.now() - startedAt,
        data: summarizeValue(data),
      });
      await this.send({
        type: "command_response",
        protocolVersion: BRIDGE_PROTOCOL_VERSION,
        requestId: request.requestId,
        ok: true,
        data,
      } satisfies BridgeCommandResponse);
    } catch (error) {
      this.debug("command_response", {
        requestId: request.requestId,
        sessionId: request.sessionId,
        name: request.name,
        ok: false,
        durationMs: Date.now() - startedAt,
        error: error instanceof Error ? error.message : String(error),
      });
      await this.send({
        type: "command_response",
        protocolVersion: BRIDGE_PROTOCOL_VERSION,
        requestId: request.requestId,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      } satisfies BridgeCommandResponse);
    }
  }

  private async sendAgentEvent(workerId: string, sessionId: string, event: RuntimeAgentEvent): Promise<void> {
    this.debug("agent_event", {
      workerId,
      sessionId,
      event: summarizeAgentEvent(event),
    });
    const message = {
      type: "agent_event",
      protocolVersion: BRIDGE_PROTOCOL_VERSION,
      workerId,
      sessionId,
      event,
    } satisfies BridgeMessage;

    if (event.type === "message_update") {
      this.enqueueCoalescedUpdate(sessionId, message);
      return;
    }

    await this.flushCoalescedUpdate(sessionId);
    await this.enqueueSend(message);
  }

  private async requestApproval(request: BridgeApprovalRequest): Promise<boolean> {
    await this.send(request);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pendingApprovals.delete(request.approvalId);
        resolve(false);
      }, 10 * 60 * 1000);
      this.pendingApprovals.set(request.approvalId, (approved) => {
        clearTimeout(timer);
        resolve(approved);
      });
    });
  }

  private startHeartbeat(): void {
    if (this.heartbeatTimer) return;
    this.heartbeatTimer = setInterval(() => {
      if (!this.workerId) return;
      void this.enqueueSend({
        type: "worker_heartbeat",
        protocolVersion: BRIDGE_PROTOCOL_VERSION,
        workerId: this.workerId,
        activeSessionIds: this.handlers.getActiveSessionIds(),
        workspaces: this.config.workspaces,
      }).catch((error) => {
        console.error(error instanceof Error ? error.message : String(error));
      });
    }, 15_000);
  }

  private enqueueSend(message: BridgeMessage): Promise<void> {
    const next = this.outboundQueue
      .catch(() => undefined)
      .then(() => this.sendWithRetry(message));
    this.outboundQueue = next.catch(() => undefined);
    return next;
  }

  private enqueueCoalescedUpdate(sessionId: string, message: BridgeMessage): void {
    this.pendingUpdates.set(sessionId, message);
    if (this.updateTimers.has(sessionId)) return;

    const timer = setTimeout(() => {
      this.updateTimers.delete(sessionId);
      void this.flushCoalescedUpdate(sessionId).catch((error) => {
        console.error(error instanceof Error ? error.message : String(error));
      });
    }, 5000);
    timer.unref?.();
    this.updateTimers.set(sessionId, timer);
  }

  private async flushCoalescedUpdate(sessionId: string): Promise<void> {
    const timer = this.updateTimers.get(sessionId);
    if (timer) {
      clearTimeout(timer);
      this.updateTimers.delete(sessionId);
    }

    const message = this.pendingUpdates.get(sessionId);
    if (!message) return;
    this.pendingUpdates.delete(sessionId);
    await this.enqueueSend(message);
  }

  private async sendWithRetry(message: BridgeMessage, attempts = 3): Promise<void> {
    let lastError: unknown;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      try {
        await this.send(message);
        return;
      } catch (error) {
        lastError = error;
        await sleep(500 * attempt);
      }
    }
    throw lastError;
  }

  private async send(message: BridgeMessage): Promise<void> {
    if (!this.workerId) return;
    const response = await this.postJson<{ ok?: boolean; error?: string }>("/api/bridge/message", {
      workerId: this.workerId,
      token: this.config.token,
      message,
    });
    if (response.error) throw new Error(response.error);
  }

  private debug(label: string, details: unknown): void {
    if (!this.config.debug) return;
    console.error(`[worker-debug] ${label} ${safeJson(details)}`);
  }

  private async postJson<T>(path: string, body: unknown): Promise<T> {
    const response = await fetch(`${this.serverUrl}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await response.json().catch(() => ({})) as T & { error?: string };
    if (!response.ok && data.error) throw new Error(data.error);
    if (!response.ok) throw new Error(`Bridge request failed with HTTP ${response.status}`);
    return data;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function summarizeAgentEvent(event: RuntimeAgentEvent): unknown {
  return {
    type: event.type,
    keys: Object.keys(event),
    messageId: typeof event.messageId === "string" ? event.messageId : undefined,
    role: typeof event.role === "string" ? event.role : undefined,
  };
}

function summarizeValue(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === "string") return value.length > 200 ? `${value.slice(0, 200)}...` : value;
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (Array.isArray(value)) return { type: "array", length: value.length };
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    return {
      type: "object",
      keys: Object.keys(record),
      sessionId: typeof record.sessionId === "string" ? record.sessionId : undefined,
      cwd: typeof record.cwd === "string" ? record.cwd : undefined,
      workspaceId: typeof record.workspaceId === "string" ? record.workspaceId : undefined,
      commandType: typeof (record.command as { type?: unknown } | undefined)?.type === "string"
        ? (record.command as { type: string }).type
        : undefined,
    };
  }
  return typeof value;
}

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

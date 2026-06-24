import { BRIDGE_PROTOCOL_VERSION, type BridgeApprovalRequest, type BridgeCommandRequest, type BridgeCommandResponse, type BridgeMessage, type WorkerHelloMessage } from "../../../lib/bridge/protocol";
import type { RuntimeAgentEvent } from "../../../lib/agent-runtime";
import type { PiWorkerConfig } from "./config";
import { LocalWorkerCommandHandlers } from "./local-command-handlers";
import { createWorkerPolicy } from "./policy";
import { mkdirSync, writeFileSync } from "fs";
import { dirname } from "path";
import { syncManagedModelProxyConfig } from "./company-model-proxy";

type WorkerSocket = WebSocket;

function toWebSocketUrl(url: string): string {
  if (url.startsWith("ws://") || url.startsWith("wss://")) return url;
  if (url.startsWith("https://")) return `wss://${url.slice("https://".length)}`;
  if (url.startsWith("http://")) return `ws://${url.slice("http://".length)}`;
  return url;
}

export class PiWorkerBridgeClient {
  private socket: WorkerSocket | null = null;
  private workerId: string | undefined;
  private heartbeatTimer: ReturnType<typeof setInterval> | undefined;
  private readonly pendingApprovals = new Map<string, (approved: boolean) => void>();
  private readonly handlers: LocalWorkerCommandHandlers;

  constructor(private readonly config: PiWorkerConfig) {
    this.handlers = new LocalWorkerCommandHandlers(
      ({ workerId, sessionId, event }) => {
        this.sendAgentEvent(workerId, sessionId, event);
      },
      (request) => this.requestApproval(request),
      createWorkerPolicy({
        allowedRoots: this.config.allowedRoots,
        workspaces: this.config.workspaces,
        denyPaths: this.config.denyPaths,
      }),
      () => syncManagedModelProxyConfig(this.config.serverUrl, this.config.token),
    );
  }

  connect(): void {
    const socket = new WebSocket(toWebSocketUrl(this.config.serverUrl));
    this.socket = socket;

    socket.addEventListener("open", () => {
      this.sendHello();
    });
    socket.addEventListener("message", (event) => {
      void this.handleRawMessage(String(event.data));
    });
    socket.addEventListener("close", () => {
      if (this.socket === socket) this.socket = null;
      if (this.heartbeatTimer) {
        clearInterval(this.heartbeatTimer);
        this.heartbeatTimer = undefined;
      }
      if (this.config.reconnect) {
        setTimeout(() => this.connect(), this.config.reconnectDelayMs);
      }
    });
    socket.addEventListener("error", () => {
      socket.close();
    });
  }

  close(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = undefined;
    }
    this.config.reconnect = false;
    this.socket?.close();
    this.socket = null;
  }

  private sendHello(): void {
    const hello: WorkerHelloMessage = {
      type: "worker_hello",
      protocolVersion: BRIDGE_PROTOCOL_VERSION,
      workerId: this.config.workerId ?? this.workerId,
      workerName: this.config.workerName,
      token: this.config.token,
      platform: `${process.platform}-${process.arch}`,
      cwd: this.config.cwd,
      workspaces: this.config.workspaces,
      capabilities: this.config.capabilities,
      defaultAgent: this.config.defaultAgent,
      version: process.env.npm_package_version,
    };
    this.send(hello);
  }

  private async handleRawMessage(raw: string): Promise<void> {
    const message = JSON.parse(raw) as BridgeMessage;
    if (message.protocolVersion !== BRIDGE_PROTOCOL_VERSION) {
      throw new Error(`Unsupported bridge protocol version: ${message.protocolVersion}`);
    }

    switch (message.type) {
      case "worker_ready":
        this.workerId = message.workerId;
        if (message.workerSecret) {
          this.config.token = message.workerSecret;
          if (this.config.secretFile) {
            mkdirSync(dirname(this.config.secretFile), { recursive: true });
            writeFileSync(this.config.secretFile, message.workerSecret, "utf8");
          }
          await syncManagedModelProxyConfig(this.config.serverUrl, message.workerSecret).catch((error) => {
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
    try {
      const data = await this.handlers.handle(request);
      this.send({
        type: "command_response",
        protocolVersion: BRIDGE_PROTOCOL_VERSION,
        requestId: request.requestId,
        ok: true,
        data,
      } satisfies BridgeCommandResponse);
    } catch (error) {
      this.send({
        type: "command_response",
        protocolVersion: BRIDGE_PROTOCOL_VERSION,
        requestId: request.requestId,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      } satisfies BridgeCommandResponse);
    }
  }

  private sendAgentEvent(workerId: string, sessionId: string, event: RuntimeAgentEvent): void {
    this.send({
      type: "agent_event",
      protocolVersion: BRIDGE_PROTOCOL_VERSION,
      workerId,
      sessionId,
      event,
    });
  }

  private async requestApproval(request: BridgeApprovalRequest): Promise<boolean> {
    this.send(request);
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
      this.send({
        type: "worker_heartbeat",
        protocolVersion: BRIDGE_PROTOCOL_VERSION,
        workerId: this.workerId,
        activeSessionIds: this.handlers.getActiveSessionIds(),
        workspaces: this.config.workspaces,
        capabilities: this.config.capabilities,
        defaultAgent: this.config.defaultAgent,
      });
    }, 15_000);
  }

  private send(message: BridgeMessage): void {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) return;
    this.socket.send(JSON.stringify(message));
  }
}

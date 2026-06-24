import type { Server } from "http";
import { WebSocketServer, type WebSocket } from "ws";
import { getBridgeBroker } from "./broker-provider";
import { BRIDGE_PROTOCOL_VERSION, type BridgeMessage, type WorkerHelloMessage } from "./protocol";
import type { BridgeBroker } from "./broker";
import { getBridgeWorkerAuthStore, type WorkerTokenValidation } from "./worker-auth";

export interface BridgeWebSocketServerOptions {
  server?: Server;
  port?: number;
  path?: string;
  broker?: BridgeBroker;
  validateToken?: (token: string) => boolean | WorkerTokenValidation | Promise<boolean | WorkerTokenValidation>;
}

export class BridgeWebSocketServer {
  readonly wss: WebSocketServer;
  private readonly broker: BridgeBroker;
  private readonly validateToken: (token: string) => boolean | WorkerTokenValidation | Promise<boolean | WorkerTokenValidation>;

  constructor(options: BridgeWebSocketServerOptions = {}) {
    this.broker = options.broker ?? getBridgeBroker();
    this.validateToken = options.validateToken ?? ((token) => getBridgeWorkerAuthStore().validate(token));
    this.wss = new WebSocketServer({
      server: options.server,
      port: options.server ? undefined : options.port,
      path: options.path ?? "/bridge",
    });
    this.wss.on("connection", (socket) => {
      this.handleConnection(socket);
    });
  }

  close(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.wss.close((error) => {
        if (error) reject(error);
        else resolve();
      });
    });
  }

  private handleConnection(socket: WebSocket): void {
    let workerId: string | undefined;
    let registered = false;

    socket.on("message", (raw) => {
      void (async () => {
        try {
          const message = JSON.parse(raw.toString()) as BridgeMessage;
          if (!registered) {
            if (message.type !== "worker_hello") {
              throw new Error("First bridge message must be worker_hello");
            }
            workerId = await this.registerWorker(message, socket);
            registered = true;
            return;
          }
          this.broker.receiveMessage(message);
        } catch (error) {
          socket.send(JSON.stringify({
            type: "bridge_error",
            protocolVersion: BRIDGE_PROTOCOL_VERSION,
            code: "bridge_message_error",
            message: error instanceof Error ? error.message : String(error),
          } satisfies BridgeMessage));
        }
      })();
    });

    socket.on("close", () => {
      if (workerId) this.broker.unregisterWorker(workerId);
    });
  }

  private async registerWorker(message: WorkerHelloMessage, socket: WebSocket): Promise<string> {
    const validation = await this.validateToken(message.token);
    const allowed = typeof validation === "boolean" ? validation : validation.ok;
    const workerSecret = typeof validation === "boolean" ? undefined : validation.workerSecret;
    const validatedWorkerId = typeof validation === "boolean" ? undefined : validation.workerId;
    if (!allowed) throw new Error("Invalid worker token");
    const record = this.broker.registerWorker({ ...message, workerId: message.workerId ?? validatedWorkerId }, {
      send(raw) {
        socket.send(raw);
      },
      close() {
        socket.close();
      },
    }, { workerSecret });
    if (workerSecret) getBridgeWorkerAuthStore().bindSecret(workerSecret, record.workerId);
    return record.workerId;
  }
}

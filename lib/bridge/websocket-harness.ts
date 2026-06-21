import { createServer } from "http";
import { BridgeBroker } from "./broker";
import { BridgeWebSocketServer } from "./websocket-server";
import { BRIDGE_PROTOCOL_VERSION } from "./protocol";

export interface BridgeWebSocketHarnessResult {
  workerCount: number;
  workerId?: string;
}

export async function runBridgeWebSocketHarness(): Promise<BridgeWebSocketHarnessResult> {
  const httpServer = createServer();
  await new Promise<void>((resolve) => httpServer.listen(0, "127.0.0.1", resolve));

  const address = httpServer.address();
  if (!address || typeof address === "string") throw new Error("Failed to bind harness server");

  const broker = new BridgeBroker({ createWorkerId: () => "ws-worker" });
  const wsServer = new BridgeWebSocketServer({
    server: httpServer,
    broker,
    validateToken: (token) => token === "test-token",
  });

  const client = new WebSocket(`ws://127.0.0.1:${address.port}/bridge`);
  client.addEventListener("open", () => {
    client.send(JSON.stringify({
      type: "worker_hello",
      protocolVersion: BRIDGE_PROTOCOL_VERSION,
      token: "test-token",
      platform: "test",
      cwd: "/tmp/project",
      workerName: "Harness Worker",
    }));
  });

  await waitFor(() => broker.workers.list().length === 1, 1000);
  const worker = broker.workers.list()[0];

  client.close();
  await wsServer.close();
  await new Promise<void>((resolve, reject) => {
    httpServer.close((error) => error ? reject(error) : resolve());
  });

  return {
    workerCount: broker.workers.list().length || (worker ? 1 : 0),
    workerId: worker?.workerId,
  };
}

async function waitFor(predicate: () => boolean, timeoutMs: number): Promise<void> {
  const startedAt = Date.now();
  while (!predicate()) {
    if (Date.now() - startedAt > timeoutMs) throw new Error("Timed out waiting for condition");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

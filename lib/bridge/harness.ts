import { BridgeBroker } from "./broker";
import { BRIDGE_PROTOCOL_VERSION, type BridgeCommandRequest, type WorkerHelloMessage } from "./protocol";

export interface BridgeHarnessResult {
  workerId: string;
  commandResult: unknown;
  receivedEvents: unknown[];
  diagnostics: ReturnType<BridgeBroker["diagnostics"]>;
}

export async function runBridgeBrokerHarness(): Promise<BridgeHarnessResult> {
  const broker = new BridgeBroker({ commandTimeoutMs: 500, createWorkerId: () => "fake-worker" });
  const sentToWorker: BridgeCommandRequest[] = [];

  const hello: WorkerHelloMessage = {
    type: "worker_hello",
    protocolVersion: BRIDGE_PROTOCOL_VERSION,
    token: "test-token",
    platform: "test",
    cwd: "/tmp/project",
  };

  const worker = broker.registerWorker(hello, {
    send(raw) {
      const message = JSON.parse(raw);
      if (message.type === "command_request") {
        sentToWorker.push(message);
        broker.receiveMessage({
          type: "command_response",
          protocolVersion: BRIDGE_PROTOCOL_VERSION,
          requestId: message.requestId,
          ok: true,
          data: { echoed: message.name },
        });
      }
    },
  });

  broker.sessions.bind({ sessionId: "session-1", workerId: worker.workerId });

  const receivedEvents: unknown[] = [];
  broker.subscribe("session-1", (event) => receivedEvents.push(event));

  const commandResult = await broker.sendCommand({
    sessionId: "session-1",
    name: "get_state",
  });

  broker.receiveMessage({
    type: "agent_event",
    protocolVersion: BRIDGE_PROTOCOL_VERSION,
    workerId: worker.workerId,
    sessionId: "session-1",
    event: { type: "agent_start" },
  });

  return {
    workerId: worker.workerId,
    commandResult,
    receivedEvents,
    diagnostics: broker.diagnostics(),
  };
}


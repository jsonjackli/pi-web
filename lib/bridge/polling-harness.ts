import { BridgeBroker } from "./broker";
import { BridgePollingTransport } from "./polling-transport";
import { BRIDGE_PROTOCOL_VERSION, type BridgeCommandRequest, type WorkerHelloMessage } from "./protocol";

export interface BridgePollingHarnessResult {
  workerId: string;
  readyCount: number;
  commandName: string;
  commandResult: unknown;
}

export async function runBridgePollingHarness(): Promise<BridgePollingHarnessResult> {
  const broker = new BridgeBroker({ commandTimeoutMs: 500, createWorkerId: () => "poll-worker" });
  const transport = new BridgePollingTransport();
  const hello: WorkerHelloMessage = {
    type: "worker_hello",
    protocolVersion: BRIDGE_PROTOCOL_VERSION,
    token: "test-token",
    platform: "test",
    cwd: "/tmp/project",
  };

  const worker = broker.registerWorker(hello, transport);
  broker.sessions.bind({ sessionId: "session-1", workerId: worker.workerId });

  const readyMessages = await transport.poll(0);
  const commandPromise = broker.sendCommand({
    sessionId: "session-1",
    name: "get_state",
  });

  const commandMessages = await transport.poll(500);
  const request = JSON.parse(commandMessages[0]) as BridgeCommandRequest;
  broker.receiveMessage({
    type: "command_response",
    protocolVersion: BRIDGE_PROTOCOL_VERSION,
    requestId: request.requestId,
    ok: true,
    data: { handled: request.name },
  });

  return {
    workerId: worker.workerId,
    readyCount: readyMessages.length,
    commandName: request.name,
    commandResult: await commandPromise,
  };
}

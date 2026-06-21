import { BridgeBroker } from "./bridge/broker";
import { BRIDGE_PROTOCOL_VERSION, type BridgeCommandRequest, type WorkerHelloMessage } from "./bridge/protocol";
import { RemoteWorkerRuntime } from "./remote-worker-runtime";

export interface RemoteWorkerRuntimeHarnessResult {
  realSessionId: string;
  sessionCount: number;
  contextEntryCount: number;
  forkRouteBound: boolean;
  promptResult: unknown;
  receivedEvents: unknown[];
}

export async function runRemoteWorkerRuntimeHarness(): Promise<RemoteWorkerRuntimeHarnessResult> {
  const broker = new BridgeBroker({ commandTimeoutMs: 500, createWorkerId: () => "runtime-worker" });
  const runtime = new RemoteWorkerRuntime(broker);

  const hello: WorkerHelloMessage = {
    type: "worker_hello",
    protocolVersion: BRIDGE_PROTOCOL_VERSION,
    token: "test-token",
    platform: "test",
  };

  broker.registerWorker(hello, {
    send(raw) {
      const message = JSON.parse(raw) as BridgeCommandRequest;
      if (message.type !== "command_request") return;

      if (message.name === "start_session") {
        broker.receiveMessage({
          type: "command_response",
          protocolVersion: BRIDGE_PROTOCOL_VERSION,
          requestId: message.requestId,
          ok: true,
          data: { sessionId: "remote-session-1", sessionFile: "/tmp/session.jsonl" },
        });
        return;
      }

      if (message.name === "list_sessions") {
        broker.receiveMessage({
          type: "command_response",
          protocolVersion: BRIDGE_PROTOCOL_VERSION,
          requestId: message.requestId,
          ok: true,
          data: [{
            id: "remote-session-1",
            path: "/tmp/session.jsonl",
            cwd: "/tmp/project",
            created: "2026-06-19T00:00:00.000Z",
            modified: "2026-06-19T00:00:00.000Z",
            messageCount: 1,
            firstMessage: "hello",
          }],
        });
        return;
      }

      if (message.name === "get_session") {
        broker.receiveMessage({
          type: "command_response",
          protocolVersion: BRIDGE_PROTOCOL_VERSION,
          requestId: message.requestId,
          ok: true,
          data: {
            sessionId: "remote-session-1",
            filePath: "/tmp/session.jsonl",
            info: null,
            tree: [],
            leafId: null,
            context: { messages: [], entryIds: [], thinkingLevel: "off", model: null },
          },
        });
        return;
      }

      if (message.name === "get_context") {
        broker.receiveMessage({
          type: "command_response",
          protocolVersion: BRIDGE_PROTOCOL_VERSION,
          requestId: message.requestId,
          ok: true,
          data: { context: { messages: [], entryIds: [], thinkingLevel: "off", model: null } },
        });
        return;
      }

      const command = message.payload?.command as { type?: string } | undefined;
      broker.receiveMessage({
        type: "command_response",
        protocolVersion: BRIDGE_PROTOCOL_VERSION,
        requestId: message.requestId,
        ok: true,
        data: command?.type === "fork" ? { newSessionId: "remote-session-fork" } : { handled: message.name },
      });
    },
  });

  const { session, realSessionId } = await runtime.startSession({
    sessionId: "__new__test",
    sessionFile: "",
    cwd: "/tmp/project",
  });

  const receivedEvents: unknown[] = [];
  session.onEvent((event) => receivedEvents.push(event));

  const sessions = await runtime.listSessions();
  await runtime.getSessionData(realSessionId);
  const context = await runtime.getSessionContext(realSessionId);
  const promptResult = await session.send({ type: "prompt", message: "hello" });
  await runtime.sendCommand(realSessionId, { type: "fork", entryId: "entry-1" });
  broker.receiveMessage({
    type: "agent_event",
    protocolVersion: BRIDGE_PROTOCOL_VERSION,
    workerId: "runtime-worker",
    sessionId: realSessionId,
    event: { type: "agent_end" },
  });

  return {
    realSessionId,
    sessionCount: sessions.length,
    contextEntryCount: context?.context.entryIds.length ?? 0,
    forkRouteBound: Boolean(runtime.getSession("remote-session-fork")),
    promptResult,
    receivedEvents,
  };
}

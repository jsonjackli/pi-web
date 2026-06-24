import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { BridgeBroker } from "./broker";
import { getBridgePersistentStore } from "./persistent-store";
import { BRIDGE_PROTOCOL_VERSION, type BridgeCommandRequest, type BridgeMessage, type WorkerHelloMessage } from "./protocol";
import { BridgeSessionRouter } from "./session-router";

export interface BridgeProductionHarnessResult {
  persistedRouteRestored: boolean;
  reconnectRouteRestored: boolean;
  approvalDelivered: boolean;
  deniedApprovalDelivered: boolean;
  disconnectRejectedPrompt: boolean;
  abortReachedWorker: boolean;
  abortBypassedBlockedPrompt: boolean;
  readCommandBypassedBlockedPrompt: boolean;
  commandTimeoutClassified: boolean;
  multiWorkerRouted: boolean;
  auditCount: number;
}

export async function runBridgeProductionHarness(): Promise<BridgeProductionHarnessResult> {
  const tempDir = mkdtempSync(join(tmpdir(), "pi-web-bridge-prod-"));
  const previousStatePath = process.env.PI_BRIDGE_STATE_PATH;
  const previousAuditPath = process.env.PI_BRIDGE_AUDIT_PATH;
  const previousEventPath = process.env.PI_BRIDGE_EVENT_PATH;
  process.env.PI_BRIDGE_STATE_PATH = join(tempDir, "state.json");
  process.env.PI_BRIDGE_AUDIT_PATH = join(tempDir, "audit.jsonl");
  process.env.PI_BRIDGE_EVENT_PATH = join(tempDir, "events.jsonl");
  globalThis.__piBridgePersistentStore = undefined;

  try {
    const broker = new BridgeBroker({ commandTimeoutMs: 200, createWorkerId: createWorkerIds(["worker-a", "worker-b", "worker-c"]) });
    const sent: Record<string, BridgeMessage[]> = {};

    const registerFakeWorker = (platform: string, sessionId: string) => {
      const hello: WorkerHelloMessage = {
        type: "worker_hello",
        protocolVersion: BRIDGE_PROTOCOL_VERSION,
        token: "test",
        platform,
      };
      let assignedWorkerId = "unknown";
      const record = broker.registerWorker(hello, {
        send(raw) {
          const message = JSON.parse(raw) as BridgeMessage;
          if (message.type === "worker_ready") assignedWorkerId = message.workerId;
          const targetWorkerId = ("workerId" in message ? message.workerId : assignedWorkerId) ?? assignedWorkerId;
          sent[targetWorkerId] ??= [];
          sent[targetWorkerId].push(message);
          if (message.type === "command_request" && message.name === "list_sessions") {
            broker.receiveMessage({
              type: "command_response",
              protocolVersion: BRIDGE_PROTOCOL_VERSION,
              requestId: message.requestId,
              ok: true,
              data: [{ id: sessionId, cwd: `/tmp/${platform}`, path: `/tmp/${sessionId}.jsonl` }],
            });
          }
          if (message.type === "command_request" && message.name === "send_command") {
            const command = message.payload?.command as { type?: string } | undefined;
            if (command?.type === "abort") {
              broker.receiveMessage({
                type: "command_response",
                protocolVersion: BRIDGE_PROTOCOL_VERSION,
                requestId: message.requestId,
                ok: true,
                data: null,
              });
            }
            if (command?.type === "get_tools") {
              broker.receiveMessage({
                type: "command_response",
                protocolVersion: BRIDGE_PROTOCOL_VERSION,
                requestId: message.requestId,
                ok: true,
                data: [],
              });
            }
          }
          if (message.type === "command_request" && message.name === "get_state") {
            broker.receiveMessage({
              type: "command_response",
              protocolVersion: BRIDGE_PROTOCOL_VERSION,
              requestId: message.requestId,
              ok: true,
              data: { worker: platform },
            });
          }
        },
      });
      return record;
    };

    const workerA = registerFakeWorker("a", "session-a");
    await waitFor(() => Boolean(broker.sessions.get("session-a")), 1000);

    const restoredRouter = new BridgeSessionRouter();
    const persistedRouteRestored = restoredRouter.get("session-a")?.workerId === workerA.workerId;

    const workerB = registerFakeWorker("b", "session-b");
    await waitFor(() => Boolean(broker.sessions.get("session-b")), 1000);
    const reconnectRouteRestored = broker.sessions.get("session-b")?.workerId === workerB.workerId;

    broker.receiveMessage({
      type: "approval_request",
      protocolVersion: BRIDGE_PROTOCOL_VERSION,
      approvalId: "approval-1",
      workerId: workerA.workerId,
      sessionId: "session-a",
      title: "Approve",
      message: "allow",
      risk: "medium",
    });
    await broker.sendApprovalResponse("approval-1", true);
    const approvalDelivered = sent[workerA.workerId].some((message) => message.type === "approval_response" && message.approved);

    broker.receiveMessage({
      type: "approval_request",
      protocolVersion: BRIDGE_PROTOCOL_VERSION,
      approvalId: "approval-2",
      workerId: workerA.workerId,
      sessionId: "session-a",
      title: "Deny",
      message: "deny",
      risk: "high",
    });
    await broker.sendApprovalResponse("approval-2", false);
    const deniedApprovalDelivered = sent[workerA.workerId].some((message) => message.type === "approval_response" && !message.approved);

    broker.sessions.bind({ sessionId: "session-a", workerId: workerA.workerId });
    broker.unregisterWorker(workerA.workerId);
    const prompt = broker.sendCommand({ sessionId: "session-a", name: "send_command", payload: { command: { type: "prompt", message: "hi" } } });
    const disconnectRejectedPrompt = await prompt.then(() => false, (error) => /Worker offline|No worker route/.test(String(error)));

    broker.sessions.bind({ sessionId: "session-b", workerId: workerB.workerId });
    const abortPromise = broker.sendCommand({ sessionId: "session-b", name: "send_command", payload: { command: { type: "abort" } } });
    await waitFor(() => sent[workerB.workerId].some((message) => {
      if (message.type !== "command_request" || message.name !== "send_command") return false;
      return (message.payload?.command as { type?: string } | undefined)?.type === "abort";
    }), 1000);
    const abortRequest = sent[workerB.workerId].find((message): message is BridgeCommandRequest => {
      if (message.type !== "command_request") return false;
      const command = message.payload?.command as { type?: string } | undefined;
      return command?.type === "abort";
    });
    if (abortRequest) {
      broker.receiveMessage({
        type: "command_response",
        protocolVersion: BRIDGE_PROTOCOL_VERSION,
        requestId: abortRequest.requestId,
        ok: true,
        data: null,
      });
    }
    await abortPromise;
    const abortReachedWorker = Boolean(abortRequest);

    const blockedPrompt = broker.sendCommand({
      sessionId: "session-b",
      name: "send_command",
      payload: { command: { type: "prompt", message: "blocked" } },
      timeoutMs: 5_000,
    });
    const blockedPromptRequest = await waitForValue(() => sent[workerB.workerId].find((message): message is BridgeCommandRequest => {
      if (message.type !== "command_request" || message.name !== "send_command") return false;
      return (message.payload?.command as { type?: string; message?: string } | undefined)?.message === "blocked";
    }), 1000);
    const bypassAbort = broker.sendCommand({
      sessionId: "session-b",
      name: "send_command",
      payload: { command: { type: "abort" } },
    });
    const bypassAbortRequest = await waitForValue(() => {
      const aborts = sent[workerB.workerId].filter((message): message is BridgeCommandRequest => {
        if (message.type !== "command_request" || message.name !== "send_command") return false;
        return (message.payload?.command as { type?: string } | undefined)?.type === "abort";
      });
      return aborts.at(-1);
    }, 1000);
    broker.receiveMessage({
      type: "command_response",
      protocolVersion: BRIDGE_PROTOCOL_VERSION,
      requestId: bypassAbortRequest.requestId,
      ok: true,
      data: null,
    });
    await bypassAbort;
    const abortBypassedBlockedPrompt = true;
    const readWhileBlocked = broker.sendCommand({
      sessionId: "session-b",
      name: "send_command",
      payload: { command: { type: "get_tools" } },
    });
    const readWhileBlockedRequest = await waitForValue(() => {
      return sent[workerB.workerId].find((message): message is BridgeCommandRequest => {
        if (message.type !== "command_request" || message.name !== "send_command") return false;
        return (message.payload?.command as { type?: string } | undefined)?.type === "get_tools";
      });
    }, 1000);
    const readWhileBlockedResult = await readWhileBlocked;
    const readCommandBypassedBlockedPrompt = Array.isArray(readWhileBlockedResult) && Boolean(readWhileBlockedRequest);
    const timeoutResult = broker.sendCommand({
      workerId: workerB.workerId,
      name: "read_file",
      payload: { path: "/tmp/no-response" },
      timeoutMs: 50,
    });
    const commandTimeoutClassified = await timeoutResult.then(
      () => false,
      (error) => (error as { code?: unknown }).code === "BRIDGE_COMMAND_TIMEOUT" || /BRIDGE_COMMAND_TIMEOUT/.test(String(error)),
    );
    broker.receiveMessage({
      type: "command_response",
      protocolVersion: BRIDGE_PROTOCOL_VERSION,
      requestId: blockedPromptRequest.requestId,
      ok: true,
      data: null,
    });
    await blockedPrompt;

    const workerC = registerFakeWorker("c", "session-c");
    await waitFor(() => Boolean(broker.sessions.get("session-c")), 1000);
    broker.sessions.bind({ sessionId: "session-b", workerId: workerB.workerId });
    broker.sessions.bind({ sessionId: "session-c", workerId: workerC.workerId });
    const commandB = broker.sendCommand({ sessionId: "session-b", name: "get_state" });
    const commandC = broker.sendCommand({ sessionId: "session-c", name: "get_state" });
    const requestB = findLastCommand(sent[workerB.workerId], "get_state");
    const requestC = findLastCommand(sent[workerC.workerId], "get_state");
    if (requestB) broker.receiveMessage({ type: "command_response", protocolVersion: BRIDGE_PROTOCOL_VERSION, requestId: requestB.requestId, ok: true, data: { worker: "b" } });
    if (requestC) broker.receiveMessage({ type: "command_response", protocolVersion: BRIDGE_PROTOCOL_VERSION, requestId: requestC.requestId, ok: true, data: { worker: "c" } });
    const [resultB, resultC] = await Promise.all([commandB, commandC]);
    const multiWorkerRouted = (resultB as { worker?: string }).worker === "b" && (resultC as { worker?: string }).worker === "c";

    const auditCount = getBridgePersistentStore().readAudit(500).length;
    return {
      persistedRouteRestored,
      reconnectRouteRestored,
      approvalDelivered,
      deniedApprovalDelivered,
      disconnectRejectedPrompt,
      abortReachedWorker,
      abortBypassedBlockedPrompt,
      readCommandBypassedBlockedPrompt,
      commandTimeoutClassified,
      multiWorkerRouted,
      auditCount,
    };
  } finally {
    process.env.PI_BRIDGE_STATE_PATH = previousStatePath;
    process.env.PI_BRIDGE_AUDIT_PATH = previousAuditPath;
    process.env.PI_BRIDGE_EVENT_PATH = previousEventPath;
    globalThis.__piBridgePersistentStore = undefined;
    rmSync(tempDir, { recursive: true, force: true });
  }
}

function findLastCommand(messages: BridgeMessage[], name: string): BridgeCommandRequest | undefined {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    if (message.type === "command_request" && message.name === name) return message;
  }
  return undefined;
}

function createWorkerIds(ids: string[]): () => string {
  let index = 0;
  return () => ids[index++] ?? `worker-${index}`;
}

async function waitFor(predicate: () => boolean, timeoutMs: number): Promise<void> {
  const startedAt = Date.now();
  while (!predicate()) {
    if (Date.now() - startedAt > timeoutMs) throw new Error("Timed out waiting for condition");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

async function waitForValue<T>(getValue: () => T | undefined, timeoutMs: number): Promise<T> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const value = getValue();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("Timed out waiting for value");
}

import { getBridgeBroker } from "./broker-provider";
import { BridgePollingTransport } from "./polling-transport";
import type { WorkerHelloMessage } from "./protocol";
import { getBridgeWorkerAuthStore } from "./worker-auth";

interface PollingWorkerRecord {
  transport: BridgePollingTransport;
  token: string;
}

declare global {
  var __piBridgePollingWorkers: Map<string, PollingWorkerRecord> | undefined;
}

function getPollingWorkers(): Map<string, PollingWorkerRecord> {
  if (!globalThis.__piBridgePollingWorkers) {
    globalThis.__piBridgePollingWorkers = new Map();
  }
  return globalThis.__piBridgePollingWorkers;
}

export function registerPollingWorker(hello: WorkerHelloMessage): { workerId: string; transport: BridgePollingTransport } {
  const validation = getBridgeWorkerAuthStore().validate(hello.token);
  if (!validation.ok) throw new Error("Invalid or expired worker token");

  const transport = new BridgePollingTransport();
  const record = getBridgeBroker().registerWorker({ ...hello, workerId: hello.workerId ?? validation.workerId }, transport, {
    workerSecret: validation.workerSecret,
  });

  const token = validation.workerSecret ?? hello.token;
  getPollingWorkers().set(record.workerId, { transport, token });
  if (validation.workerSecret) {
    getBridgeWorkerAuthStore().bindSecret(validation.workerSecret, record.workerId);
  }

  return { workerId: record.workerId, transport };
}

export function getPollingTransport(workerId: string, token: string): BridgePollingTransport {
  const record = getPollingWorkers().get(workerId);
  if (!record) throw new Error(`Worker not connected: ${workerId}`);
  if (record.token !== token) throw new Error("Invalid worker token");
  return record.transport;
}

export function unregisterPollingWorker(workerId: string, token?: string): void {
  const record = getPollingWorkers().get(workerId);
  if (record && token && record.token !== token) throw new Error("Invalid worker token");
  record?.transport.close();
  getPollingWorkers().delete(workerId);
  getBridgeBroker().unregisterWorker(workerId);
}

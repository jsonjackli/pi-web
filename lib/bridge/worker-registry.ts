import type { WorkerHelloMessage, WorkerWorkspace } from "./protocol";

export interface BridgeWorkerTransport {
  send(message: string): void | Promise<void>;
  close?(): void;
}

export interface BridgeWorkerRecord {
  workerId: string;
  workerName?: string;
  platform: string;
  cwd?: string;
  workspaces: WorkerWorkspace[];
  version?: string;
  protocolVersion: number;
  connectedAt: number;
  lastSeenAt: number;
  activeSessionIds: string[];
  transport: BridgeWorkerTransport;
}

export class BridgeWorkerRegistry {
  private readonly workers = new Map<string, BridgeWorkerRecord>();

  register(hello: WorkerHelloMessage, transport: BridgeWorkerTransport, assignedWorkerId: string): BridgeWorkerRecord {
    const now = Date.now();
    const record: BridgeWorkerRecord = {
      workerId: assignedWorkerId,
      workerName: hello.workerName,
      platform: hello.platform,
      cwd: hello.cwd,
      workspaces: normalizeWorkspaces(hello),
      version: hello.version,
      protocolVersion: hello.protocolVersion,
      connectedAt: now,
      lastSeenAt: now,
      activeSessionIds: [],
      transport,
    };
    this.workers.set(record.workerId, record);
    return record;
  }

  get(workerId: string): BridgeWorkerRecord | undefined {
    return this.workers.get(workerId);
  }

  has(workerId: string): boolean {
    return this.workers.has(workerId);
  }

  heartbeat(workerId: string, activeSessionIds?: string[]): BridgeWorkerRecord | undefined {
    const worker = this.workers.get(workerId);
    if (!worker) return undefined;
    worker.lastSeenAt = Date.now();
    if (activeSessionIds) worker.activeSessionIds = activeSessionIds;
    return worker;
  }

  updateWorkspaces(workerId: string, workspaces: WorkerWorkspace[] | undefined): BridgeWorkerRecord | undefined {
    const worker = this.workers.get(workerId);
    if (!worker || !workspaces) return worker;
    worker.workspaces = workspaces
      .filter((workspace) => workspace.cwd && workspace.enabled !== false)
      .map((workspace, index) => ({
        workspaceId: workspace.workspaceId || `workspace-${index + 1}`,
        name: workspace.name,
        cwd: workspace.cwd,
        enabled: workspace.enabled ?? true,
      }));
    worker.cwd = worker.workspaces[0]?.cwd ?? worker.cwd;
    return worker;
  }

  unregister(workerId: string): BridgeWorkerRecord | undefined {
    const worker = this.workers.get(workerId);
    if (!worker) return undefined;
    this.workers.delete(workerId);
    return worker;
  }

  list(): BridgeWorkerRecord[] {
    return [...this.workers.values()];
  }
}

function normalizeWorkspaces(hello: WorkerHelloMessage): WorkerWorkspace[] {
  const workspaces = (hello.workspaces ?? [])
    .filter((workspace) => workspace.cwd && workspace.enabled !== false)
    .map((workspace, index) => ({
      workspaceId: workspace.workspaceId || `workspace-${index + 1}`,
      name: workspace.name,
      cwd: workspace.cwd,
      enabled: workspace.enabled ?? true,
    }));
  if (workspaces.length > 0) return workspaces;
  return hello.cwd ? [{ workspaceId: "default", name: "Default", cwd: hello.cwd, enabled: true }] : [];
}

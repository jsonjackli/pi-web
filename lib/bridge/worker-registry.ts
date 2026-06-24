import type { WorkerAgentCapability, WorkerAgentType, WorkerCapabilities, WorkerHelloMessage, WorkerWorkspace } from "./protocol";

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
  capabilities: WorkerCapabilities;
  defaultAgent: WorkerAgentType;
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
      capabilities: normalizeCapabilities(hello.capabilities),
      defaultAgent: normalizeDefaultAgent(hello.defaultAgent, hello.capabilities),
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

  updateCapabilities(
    workerId: string,
    capabilities: WorkerCapabilities | undefined,
    defaultAgent: WorkerAgentType | undefined,
  ): BridgeWorkerRecord | undefined {
    const worker = this.workers.get(workerId);
    if (!worker) return undefined;
    if (capabilities) worker.capabilities = normalizeCapabilities(capabilities);
    worker.defaultAgent = normalizeDefaultAgent(defaultAgent, worker.capabilities);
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

const AGENT_TYPES: WorkerAgentType[] = ["pi", "codex", "claude", "gemini", "generic-cli"];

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

function normalizeCapabilities(capabilities: WorkerCapabilities | undefined): WorkerCapabilities {
  const incoming = new Map<WorkerAgentType, WorkerAgentCapability>();
  for (const item of capabilities?.agents ?? []) {
    if (!AGENT_TYPES.includes(item.type)) continue;
    incoming.set(item.type, {
      type: item.type,
      available: Boolean(item.available),
      label: item.label,
      configured: item.configured ?? item.available,
      reason: item.reason,
    });
  }
  if (!incoming.has("pi")) {
    incoming.set("pi", { type: "pi", available: true, label: "Pi", configured: true });
  }
  return { agents: AGENT_TYPES.map((type) => incoming.get(type) ?? defaultUnavailableAgent(type)) };
}

function normalizeDefaultAgent(defaultAgent: WorkerAgentType | undefined, capabilities: WorkerCapabilities | undefined): WorkerAgentType {
  const normalized = normalizeCapabilities(capabilities);
  const requested = defaultAgent && normalized.agents.find((agent) => agent.type === defaultAgent && agent.available);
  return requested?.type ?? "pi";
}

function defaultUnavailableAgent(type: WorkerAgentType): WorkerAgentCapability {
  return {
    type,
    available: false,
    label: agentLabel(type),
    configured: false,
    reason: "Not configured on this worker",
  };
}

function agentLabel(type: WorkerAgentType): string {
  switch (type) {
    case "pi":
      return "Pi";
    case "codex":
      return "Codex";
    case "claude":
      return "Claude";
    case "gemini":
      return "Gemini";
    case "generic-cli":
      return "Generic CLI";
  }
}

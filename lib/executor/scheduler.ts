import { getBridgeBroker } from "@/lib/bridge/broker-provider";
import type { WorkerWorkspace } from "@/lib/bridge/protocol";
import type { BridgeWorkerRecord } from "@/lib/bridge/worker-registry";
import {
  listAgentProfiles,
  listRuntimePools,
} from "./store";
import type { AgentProfile, ExecutionTicket, RuntimePool } from "./types";

export interface ScheduledRuntimeTarget {
  workerId?: string;
  workspaceId?: string;
  model?: { provider: string; modelId: string };
  toolNames?: string[];
  cliCommand?: string;
  agentProfileId?: string;
  runtimePoolId?: string;
  policyLevel?: RuntimePool["policyLevel"];
}

export async function scheduleRuntimeForTicket(ticket: ExecutionTicket): Promise<ScheduledRuntimeTarget> {
  const [profiles, pools] = await Promise.all([listAgentProfiles(), listRuntimePools()]);
  const profile = resolveAgentProfile(ticket, profiles);
  const workerTarget = resolveWorkerTarget(ticket, pools);
  return {
    ...workerTarget,
    model: profile?.model,
    toolNames: profile?.toolNames,
    cliCommand: profile?.cliCommand,
    agentProfileId: profile?.id,
  };
}

function resolveAgentProfile(ticket: ExecutionTicket, profiles: AgentProfile[]): AgentProfile | undefined {
  if (ticket.agentProfileId) {
    const exact = profiles.find((profile) => profile.id === ticket.agentProfileId);
    if (exact) return exact;
  }
  return profiles.find((profile) => profile.provider === ticket.agentProvider && profile.isTeamDefault);
}

function resolveWorkerTarget(ticket: ExecutionTicket, pools: RuntimePool[]): ScheduledRuntimeTarget {
  const cwd = ticket.repo.localPath;

  const workers = getBridgeBroker().onlineWorkers()
    .sort((a, b) => b.lastSeenAt - a.lastSeenAt || b.connectedAt - a.connectedAt);
  if (workers.length === 0) return {};

  if (ticket.repo.workerId) {
    const worker = workers.find((item) => item.workerId === ticket.repo.workerId);
    if (worker) {
      const workspace = ticket.repo.workspaceId
        ? worker.workspaces.find((item) => item.workspaceId === ticket.repo.workspaceId && item.enabled !== false)
        : worker.workspaces.find((item) => item.cwd === cwd && item.enabled !== false);
      if (workspace) {
        return { workerId: worker.workerId, workspaceId: workspace.workspaceId };
      }
    }
  }

  if (!cwd) return {};

  const enabledPools = pools
    .filter((pool) => pool.enabled && (!pool.provider || pool.provider === ticket.agentProvider))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

  for (const pool of enabledPools) {
    const match = findWorkerWorkspace(workers, cwd, pool);
    if (match) {
      return {
        workerId: match.worker.workerId,
        workspaceId: match.workspace.workspaceId,
        runtimePoolId: pool.id,
        policyLevel: pool.policyLevel,
      };
    }
  }

  const match = findWorkerWorkspace(workers, cwd);
  return match ? { workerId: match.worker.workerId, workspaceId: match.workspace.workspaceId } : {};
}

function findWorkerWorkspace(
  workers: BridgeWorkerRecord[],
  cwd: string,
  pool?: RuntimePool
): { worker: BridgeWorkerRecord; workspace: WorkerWorkspace } | null {
  for (const worker of workers) {
    if (pool?.workerIds.length && !pool.workerIds.includes(worker.workerId)) continue;
    const workspace = worker.workspaces.find((item) => {
      if (item.enabled === false) return false;
      if (pool?.workspaceIds.length && !pool.workspaceIds.includes(item.workspaceId)) return false;
      return item.cwd === cwd;
    });
    if (workspace) return { worker, workspace };
  }
  return null;
}

import { homedir } from "os";
import { join } from "path";
import { spawnSync } from "child_process";
import type { WorkerAgentCapability, WorkerAgentType, WorkerCapabilities, WorkerWorkspace } from "../../../lib/bridge/protocol";

export interface PiWorkerConfig {
  serverUrl: string;
  token: string;
  cwd?: string;
  workspaces: WorkerWorkspace[];
  workerId?: string;
  workerName?: string;
  capabilities: WorkerCapabilities;
  defaultAgent: WorkerAgentType;
  secretFile?: string;
  reconnectDelayMs: number;
  reconnect: boolean;
  allowedRoots: string[];
  denyPaths: string[];
  debug: boolean;
}

export function parseWorkerArgs(argv: string[]): PiWorkerConfig {
  const args = new Map<string, string>();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith("--")) continue;
    const key = arg.slice(2);
    const next = argv[i + 1];
    if (!next || next.startsWith("--")) {
      args.set(key, "true");
      continue;
    }
    args.set(key, next);
    i++;
  }

  const serverUrl = args.get("server") ?? process.env.PI_WORKER_SERVER;
  const token = args.get("token") ?? process.env.PI_WORKER_TOKEN;
  if (!serverUrl) throw new Error("--server or PI_WORKER_SERVER is required");
  if (!token) throw new Error("--token or PI_WORKER_TOKEN is required");

  const cwd = expandHome(args.get("cwd") ?? process.env.PI_WORKER_CWD);
  const workspaces = parseWorkspaces(args.get("workspaces") ?? process.env.PI_WORKER_WORKSPACES, cwd);
  const capabilities = parseCapabilities(args.get("agent-capabilities") ?? process.env.PI_WORKER_AGENT_CAPABILITIES);
  const defaultAgent = parseDefaultAgent(args.get("default-agent") ?? process.env.PI_WORKER_DEFAULT_AGENT, capabilities);

  return {
    serverUrl,
    token,
    cwd,
    workspaces,
    workerId: args.get("worker-id") ?? process.env.PI_WORKER_ID,
    workerName: args.get("name") ?? process.env.PI_WORKER_NAME,
    capabilities,
    defaultAgent,
    secretFile: args.get("secret-file") ?? process.env.PI_WORKER_SECRET_FILE,
    reconnectDelayMs: Number(args.get("reconnect-delay-ms") ?? process.env.PI_WORKER_RECONNECT_DELAY_MS ?? 2000),
    reconnect: args.get("no-reconnect") !== "true",
    allowedRoots: splitList(args.get("allowed-roots") ?? process.env.PI_WORKER_ALLOWED_ROOTS),
    denyPaths: splitList(args.get("deny-paths") ?? process.env.PI_WORKER_DENY_PATHS),
    debug: parseBoolean(args.get("debug") ?? process.env.PI_WORKER_DEBUG),
  };
}

const AGENT_TYPES: WorkerAgentType[] = ["pi", "codex", "claude", "gemini", "generic-cli"];

function parseCapabilities(value: string | undefined): WorkerCapabilities {
  if (value) {
    try {
      const parsed = JSON.parse(value) as Partial<WorkerCapabilities>;
      if (Array.isArray(parsed.agents)) {
        return normalizeCapabilities(parsed.agents);
      }
      if (Array.isArray(parsed)) {
        return normalizeCapabilities(parsed as WorkerAgentCapability[]);
      }
    } catch {
      // Fall through to auto-detect.
    }
  }
  return normalizeCapabilities([
    { type: "pi", available: true, label: "Pi", configured: true },
    autoDetectedCli("codex", "Codex"),
    autoDetectedCli("claude", "Claude"),
    autoDetectedCli("gemini", "Gemini"),
    { type: "generic-cli", available: false, label: "Generic CLI", configured: false, reason: "Configure in runtime setup" },
  ]);
}

function normalizeCapabilities(agents: WorkerAgentCapability[]): WorkerCapabilities {
  const byType = new Map<WorkerAgentType, WorkerAgentCapability>();
  for (const agent of agents) {
    if (!AGENT_TYPES.includes(agent.type)) continue;
    byType.set(agent.type, {
      type: agent.type,
      available: Boolean(agent.available),
      label: agent.label ?? agentLabel(agent.type),
      configured: agent.configured ?? agent.available,
      reason: agent.reason,
    });
  }
  if (!byType.has("pi")) {
    byType.set("pi", { type: "pi", available: true, label: "Pi", configured: true });
  }
  return { agents: AGENT_TYPES.map((type) => byType.get(type) ?? unavailableAgent(type)) };
}

function parseDefaultAgent(value: string | undefined, capabilities: WorkerCapabilities): WorkerAgentType {
  const requested = AGENT_TYPES.find((type) => type === value);
  if (requested && capabilities.agents.some((agent) => agent.type === requested && agent.available)) return requested;
  return capabilities.agents.find((agent) => agent.available && agent.type !== "generic-cli")?.type ?? "pi";
}

function autoDetectedCli(type: WorkerAgentType, label: string): WorkerAgentCapability {
  const available = commandExists(type);
  return {
    type,
    label,
    available,
    configured: available,
    reason: available ? undefined : `${label} CLI was not found in PATH`,
  };
}

function commandExists(command: string): boolean {
  const result = spawnSync("sh", ["-lc", `command -v ${command}`], { stdio: "ignore" });
  return result.status === 0;
}

function unavailableAgent(type: WorkerAgentType): WorkerAgentCapability {
  return { type, label: agentLabel(type), available: false, configured: false, reason: "Not configured on this worker" };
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

function parseWorkspaces(value: string | undefined, fallbackCwd: string | undefined): WorkerWorkspace[] {
  if (value) {
    try {
      const parsed = JSON.parse(value) as Array<Partial<WorkerWorkspace>>;
      if (Array.isArray(parsed)) {
        const workspaces: WorkerWorkspace[] = [];
        for (const [index, workspace] of parsed.entries()) {
            const cwd = typeof workspace.cwd === "string" ? expandHome(workspace.cwd) : undefined;
            if (!cwd) continue;
            workspaces.push({
              workspaceId: typeof workspace.workspaceId === "string" && workspace.workspaceId ? workspace.workspaceId : `workspace-${index + 1}`,
              name: typeof workspace.name === "string" ? workspace.name : undefined,
              cwd,
              enabled: workspace.enabled !== false,
            });
        }
        return workspaces;
      }
    } catch {
      // Fall back to cwd below.
    }
  }
  return fallbackCwd ? [{ workspaceId: "default", name: "Default", cwd: fallbackCwd, enabled: true }] : [];
}

function expandHome(value: string | undefined): string | undefined {
  if (!value) return undefined;
  if (value === "~") return homedir();
  if (value.startsWith("~/")) return join(homedir(), value.slice(2));
  return value;
}

function splitList(value: string | undefined): string[] {
  return value?.split(",").map((item) => item.trim()).filter(Boolean) ?? [];
}

function parseBoolean(value: string | undefined): boolean {
  return value === "1" || value === "true" || value === "yes" || value === "on";
}

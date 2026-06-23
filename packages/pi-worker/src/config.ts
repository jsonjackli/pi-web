import { homedir } from "os";
import { join } from "path";
import type { WorkerWorkspace } from "../../../lib/bridge/protocol";

export interface PiWorkerConfig {
  serverUrl: string;
  token: string;
  cwd?: string;
  workspaces: WorkerWorkspace[];
  workerId?: string;
  workerName?: string;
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

  return {
    serverUrl,
    token,
    cwd,
    workspaces,
    workerId: args.get("worker-id") ?? process.env.PI_WORKER_ID,
    workerName: args.get("name") ?? process.env.PI_WORKER_NAME,
    secretFile: args.get("secret-file") ?? process.env.PI_WORKER_SECRET_FILE,
    reconnectDelayMs: Number(args.get("reconnect-delay-ms") ?? process.env.PI_WORKER_RECONNECT_DELAY_MS ?? 2000),
    reconnect: args.get("no-reconnect") !== "true",
    allowedRoots: splitList(args.get("allowed-roots") ?? process.env.PI_WORKER_ALLOWED_ROOTS),
    denyPaths: splitList(args.get("deny-paths") ?? process.env.PI_WORKER_DENY_PATHS),
    debug: parseBoolean(args.get("debug") ?? process.env.PI_WORKER_DEBUG),
  };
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

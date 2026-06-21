import { resolve, relative, isAbsolute } from "path";
import type { WorkerWorkspace } from "../../../lib/bridge/protocol";

export type PolicyDecision =
  | { action: "allow" }
  | { action: "deny"; reason: string }
  | { action: "ask"; reason: string; risk: "low" | "medium" | "high" };

export interface WorkerPolicy {
  allowedRoots: string[];
  workspaces: WorkerWorkspace[];
  denyPaths: string[];
  bashDefault: "allow" | "ask" | "deny";
  writeDefault: "allow" | "ask" | "deny";
}

const DEFAULT_DENY_PATTERNS = [
  ".env",
  ".env.",
  ".ssh/",
  "id_rsa",
  "id_ed25519",
  "token",
  "secret",
];

const DEFAULT_RISKY_BASH = [
  "sudo ",
  "rm -rf /",
  "curl ",
  "wget ",
  "| sh",
  "| bash",
];

export function createWorkerPolicy(input: Partial<WorkerPolicy> = {}): WorkerPolicy {
  const workspaces = input.workspaces ?? [];
  return {
    allowedRoots: input.allowedRoots ?? workspaces.map((workspace) => workspace.cwd),
    workspaces,
    denyPaths: [...DEFAULT_DENY_PATTERNS, ...(input.denyPaths ?? [])],
    bashDefault: input.bashDefault ?? "ask",
    writeDefault: input.writeDefault ?? "ask",
  };
}

export function evaluateCwd(cwd: string, policy: WorkerPolicy): PolicyDecision {
  if (policy.allowedRoots.length === 0) return { action: "allow" };
  const resolvedCwd = resolve(cwd);
  const allowed = policy.allowedRoots.some((root) => isWithin(resolvedCwd, resolve(root)));
  return allowed ? { action: "allow" } : { action: "deny", reason: `cwd is outside allowed roots: ${cwd}` };
}

export function evaluateCommand(command: Record<string, unknown>, policy: WorkerPolicy): PolicyDecision {
  if (command.type === "bash" && typeof command.command === "string") {
    const lower = command.command.toLowerCase();
    if (DEFAULT_RISKY_BASH.some((pattern) => lower.includes(pattern))) {
      return { action: "ask", reason: `Risky bash command: ${command.command}`, risk: "high" };
    }
    return decisionFromDefault(policy.bashDefault, "bash command requires approval", "medium");
  }

  if ((command.type === "write" || command.type === "edit") && typeof command.path === "string") {
    const pathDecision = evaluatePath(command.path, policy);
    if (pathDecision.action !== "allow") return pathDecision;
    return decisionFromDefault(policy.writeDefault, `${command.type} requires approval`, "medium");
  }

  return { action: "allow" };
}

export function evaluatePath(filePath: string, policy: WorkerPolicy): PolicyDecision {
  const normalized = filePath.replace(/\\/g, "/").toLowerCase();
  const denied = policy.denyPaths.some((pattern) => normalized.includes(pattern.toLowerCase()));
  if (denied) return { action: "deny", reason: `Path is denied by worker policy: ${filePath}` };
  return { action: "allow" };
}

function decisionFromDefault(value: "allow" | "ask" | "deny", reason: string, risk: "low" | "medium" | "high"): PolicyDecision {
  if (value === "allow") return { action: "allow" };
  if (value === "deny") return { action: "deny", reason };
  return { action: "ask", reason, risk };
}

function isWithin(target: string, root: string): boolean {
  const rel = relative(root, target);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

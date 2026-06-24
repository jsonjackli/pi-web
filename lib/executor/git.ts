import { exec, execFile } from "child_process";
import { promisify } from "util";
import type { ExecutionRun, ExecutionTicket } from "./types";

const execFileAsync = promisify(execFile);
const execAsync = promisify(exec);

const MAX_OUTPUT_CHARS = 12_000;

export interface PreparedGitWorkspace {
  branch: string;
  baseBranch?: string;
}

export interface ValidationResult {
  ok: boolean;
  exitCode: number;
  summary: string;
}

export interface PublishResult {
  commitSha?: string;
  prUrl?: string;
  changedFiles: string[];
  pushed: boolean;
}

export interface PublishPreflightResult {
  ok: boolean;
  checks: Array<{
    name: "workspace" | "origin" | "github_repo" | "github_auth" | "base_branch";
    ok: boolean;
    message: string;
  }>;
  repo?: { owner: string; name: string };
  authMethod?: "gh" | "token";
}

export async function prepareGitWorkspace(ticket: ExecutionTicket, run: ExecutionRun, cwd: string): Promise<PreparedGitWorkspace> {
  await git(cwd, ["rev-parse", "--show-toplevel"]);
  const branch = ticket.repo.currentBranch || buildExecutorBranchName(ticket, run);
  const baseBranch = ticket.repo.baseBranch?.trim() || undefined;
  const branches = await git(cwd, ["branch", "--list", branch]);
  if (branches.stdout.trim()) {
    await git(cwd, ["checkout", branch]);
    return { branch, baseBranch };
  }
  if (baseBranch) {
    await git(cwd, ["checkout", baseBranch]);
  }
  await git(cwd, ["checkout", "-b", branch]);
  return { branch, baseBranch };
}

export async function checkPublishPreflight(ticket: ExecutionTicket, cwd: string): Promise<PublishPreflightResult> {
  const checks: PublishPreflightResult["checks"] = [];
  let repo: { owner: string; name: string } | null = null;
  let authMethod: PublishPreflightResult["authMethod"];

  try {
    await git(cwd, ["rev-parse", "--show-toplevel"]);
    checks.push({ name: "workspace", ok: true, message: "Workspace is a git repository." });
  } catch (error) {
    checks.push({ name: "workspace", ok: false, message: `Workspace is not a usable git repository: ${commandError(error)}` });
  }

  try {
    const origin = (await git(cwd, ["remote", "get-url", "origin"])).stdout.trim();
    checks.push({ name: "origin", ok: true, message: `Origin remote configured: ${origin}` });
    repo = parseGitHubRepo(ticket.repo.repoUrl) ?? parseGitHubRepo(origin);
  } catch (error) {
    checks.push({ name: "origin", ok: false, message: `Origin remote is missing: ${commandError(error)}` });
    repo = parseGitHubRepo(ticket.repo.repoUrl);
  }

  if (repo) {
    checks.push({ name: "github_repo", ok: true, message: `GitHub repo resolved: ${repo.owner}/${repo.name}` });
  } else {
    checks.push({ name: "github_repo", ok: false, message: "Could not resolve a github.com repository from ticket.repo.repoUrl or origin." });
  }

  if (await hasGitHubCliAuth(cwd)) {
    authMethod = "gh";
    checks.push({ name: "github_auth", ok: true, message: "GitHub CLI is installed and authenticated." });
  } else if (githubToken()) {
    authMethod = "token";
    checks.push({ name: "github_auth", ok: true, message: "GitHub token environment is configured." });
  } else {
    checks.push({ name: "github_auth", ok: false, message: "Neither authenticated gh nor GH_TOKEN/GITHUB_TOKEN is available." });
  }

  if (ticket.repo.baseBranch?.trim()) {
    checks.push({ name: "base_branch", ok: true, message: `Base branch configured: ${ticket.repo.baseBranch}` });
  } else {
    checks.push({ name: "base_branch", ok: true, message: "Base branch will use GitHub default branch when creating the PR." });
  }

  return {
    ok: checks.every((check) => check.ok),
    checks,
    repo: repo ?? undefined,
    authMethod,
  };
}

export async function runValidationCommand(cwd: string, command?: string): Promise<ValidationResult | undefined> {
  if (!command?.trim()) return undefined;
  try {
    const result = await execAsync(command, { cwd, timeout: 10 * 60_000, maxBuffer: 1024 * 1024 });
    return {
      ok: true,
      exitCode: 0,
      summary: compactOutput([result.stdout, result.stderr].filter(Boolean).join("\n")) || "Validation passed.",
    };
  } catch (error) {
    const err = error as Error & { code?: number; stdout?: string; stderr?: string };
    return {
      ok: false,
      exitCode: typeof err.code === "number" ? err.code : 1,
      summary: compactOutput([err.stdout, err.stderr, err.message].filter(Boolean).join("\n")) || "Validation failed.",
    };
  }
}

export async function publishGitChanges(input: {
  cwd: string;
  ticket: ExecutionTicket;
  run: ExecutionRun;
  branch: string;
  validation?: ValidationResult;
}): Promise<PublishResult> {
  const changedFiles = await getChangedFiles(input.cwd);
  if (changedFiles.length === 0) return { changedFiles, pushed: false };
  if (!input.branch) throw new Error("Cannot publish changes without a branch.");
  await verifyPublishReadiness(input.cwd, input.ticket);

  await git(input.cwd, ["add", "-A"]);
  await git(input.cwd, ["commit", "-m", buildCommitMessage(input.ticket, input.validation)]);
  const commitSha = (await git(input.cwd, ["rev-parse", "HEAD"])).stdout.trim();

  let prUrl = input.ticket.repo.currentPrUrl;
  await git(input.cwd, ["push", "-u", "origin", input.branch]).catch((error) => {
    throw new Error(`Git push failed: ${commandError(error)}`);
  });

  if (!prUrl) {
    prUrl = await createPullRequest(input.cwd, input.ticket, input.branch).catch((error) => {
      throw new Error(`Pull request creation failed: ${commandError(error)}`);
    });
  }

  return { commitSha, prUrl, changedFiles, pushed: true };
}

export async function getChangedFiles(cwd: string): Promise<string[]> {
  const result = await git(cwd, ["status", "--porcelain"]);
  return result.stdout
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => line.slice(3).trim())
    .filter(Boolean);
}

async function createPullRequest(cwd: string, ticket: ExecutionTicket, branch: string): Promise<string> {
  if (!(await hasGitHubCliAuth(cwd))) {
    return createPullRequestWithGitHubApi(cwd, ticket, branch);
  }
  const args = [
    "pr",
    "create",
    "--title",
    `${ticket.key}: ${ticket.title}`,
    "--body",
    buildPullRequestBody(ticket),
    "--head",
    branch,
  ];
  if (ticket.repo.baseBranch) args.push("--base", ticket.repo.baseBranch);
  const result = await execFileAsync("gh", args, { cwd, timeout: 120_000, maxBuffer: 1024 * 1024 });
  return result.stdout.trim().split("\n").find((line) => line.startsWith("http")) ?? result.stdout.trim();
}

async function verifyPublishReadiness(cwd: string, ticket: ExecutionTicket): Promise<void> {
  await git(cwd, ["remote", "get-url", "origin"]).catch((error) => {
    throw new Error(`Git remote origin is required before publishing: ${commandError(error)}`);
  });
  if (!ticket.repo.currentPrUrl) {
    if (await hasGitHubCliAuth(cwd)) return;
    const token = githubToken();
    const repo = await resolveGitHubRepo(cwd, ticket);
    if (token && repo) return;
    throw new Error("GitHub authentication is required before creating a PR. Install/authenticate gh or set GH_TOKEN/GITHUB_TOKEN with a GitHub repo URL.");
  }
}

async function hasGitHubCliAuth(cwd: string): Promise<boolean> {
  try {
    await execFileAsync("gh", ["auth", "status"], { cwd, timeout: 30_000, maxBuffer: 1024 * 1024 });
    return true;
  } catch {
    return false;
  }
}

async function createPullRequestWithGitHubApi(cwd: string, ticket: ExecutionTicket, branch: string): Promise<string> {
  const token = githubToken();
  if (!token) throw new Error("GH_TOKEN or GITHUB_TOKEN is required for GitHub API PR creation.");
  const repo = await resolveGitHubRepo(cwd, ticket);
  if (!repo) throw new Error("A github.com repoUrl or origin remote is required for GitHub API PR creation.");
  const base = ticket.repo.baseBranch || await getGitHubDefaultBranch(repo, token);
  const response = await fetch(`https://api.github.com/repos/${repo.owner}/${repo.name}/pulls`, {
    method: "POST",
    headers: githubHeaders(token),
    body: JSON.stringify({
      title: `${ticket.key}: ${ticket.title}`,
      body: buildPullRequestBody(ticket),
      head: branch,
      base,
    }),
  });
  const body = await response.json().catch(() => ({})) as { html_url?: string; message?: string };
  if (!response.ok) throw new Error(body.message || `GitHub API returned HTTP ${response.status}`);
  if (!body.html_url) throw new Error("GitHub API did not return a pull request URL.");
  return body.html_url;
}

async function getGitHubDefaultBranch(repo: { owner: string; name: string }, token: string): Promise<string> {
  const response = await fetch(`https://api.github.com/repos/${repo.owner}/${repo.name}`, {
    headers: githubHeaders(token),
  });
  const body = await response.json().catch(() => ({})) as { default_branch?: string };
  if (!response.ok || !body.default_branch) return "main";
  return body.default_branch;
}

async function resolveGitHubRepo(cwd: string, ticket: ExecutionTicket): Promise<{ owner: string; name: string } | null> {
  return parseGitHubRepo(ticket.repo.repoUrl) ?? parseGitHubRepo((await git(cwd, ["remote", "get-url", "origin"])).stdout.trim());
}

function parseGitHubRepo(value?: string): { owner: string; name: string } | null {
  if (!value) return null;
  const httpsMatch = value.match(/^https:\/\/github\.com\/([^/]+)\/(.+?)(?:\.git)?\/?$/);
  if (httpsMatch) return { owner: httpsMatch[1], name: httpsMatch[2] };
  const sshMatch = value.match(/^git@github\.com:([^/]+)\/(.+?)(?:\.git)?$/);
  if (sshMatch) return { owner: sshMatch[1], name: sshMatch[2] };
  return null;
}

function githubToken(): string | undefined {
  return process.env.GH_TOKEN || process.env.GITHUB_TOKEN || undefined;
}

function githubHeaders(token: string): Record<string, string> {
  return {
    accept: "application/vnd.github+json",
    authorization: `Bearer ${token}`,
    "content-type": "application/json",
    "x-github-api-version": "2022-11-28",
  };
}

async function git(cwd: string, args: string[]) {
  return execFileAsync("git", args, { cwd, timeout: 120_000, maxBuffer: 1024 * 1024 });
}

function buildExecutorBranchName(ticket: ExecutionTicket, run: ExecutionRun): string {
  const key = ticket.key.replace(/[^A-Za-z0-9._-]/g, "-");
  return `ai/${key}-${run.id.replace(/-/g, "").slice(0, 8)}`;
}

function buildCommitMessage(ticket: ExecutionTicket, validation?: ValidationResult): string {
  const lines = [`${ticket.key}: ${ticket.title}`, ""];
  if (validation) lines.push(`Validation: ${validation.ok ? "passed" : "failed"}`, "");
  lines.push("Generated by AI Executor.");
  return lines.join("\n");
}

function buildPullRequestBody(ticket: ExecutionTicket): string {
  return [
    `Execution ticket: ${ticket.key}`,
    ticket.sourceRequirementId ? `Requirement: ${ticket.sourceRequirementId}` : "",
    "",
    "Goal:",
    ticket.goal || "(not provided)",
    "",
    "Acceptance criteria:",
    ticket.acceptanceCriteria || "(not provided)",
  ].filter((line) => line !== "").join("\n");
}

function compactOutput(output: string): string {
  if (output.length <= MAX_OUTPUT_CHARS) return output;
  return `${output.slice(0, MAX_OUTPUT_CHARS)}\n...[truncated]...`;
}

function commandError(error: unknown): string {
  const err = error as Error & { stdout?: string; stderr?: string };
  return compactOutput([err.stderr, err.stdout, err.message].filter(Boolean).join("\n")) || "unknown command error";
}

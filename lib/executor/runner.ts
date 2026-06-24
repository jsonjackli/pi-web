import { existsSync } from "fs";
import { getAgentRuntime } from "@/lib/agent-runtime-provider";
import { getBridgeBroker } from "@/lib/bridge/broker-provider";
import { cacheSessionPath } from "@/lib/session-reader";
import { enqueueRequirementCallback } from "./callbacks";
import { buildExecutionContextSnapshot } from "./context";
import { getChangedFiles, prepareGitWorkspace, publishGitChanges, runValidationCommand } from "./git";
import { runGenericCliAdapter } from "./generic-cli";
import { scheduleRuntimeForTicket } from "./scheduler";
import type { ScheduledRuntimeTarget } from "./scheduler";
import type { ExecutionTicket } from "./types";
import {
  addExecutionMessage,
  appendExecutionRunEvent,
  claimNextExecutionRunQueueItem,
  completeExecutionRunQueueItem,
  createContextSnapshot,
  createExecutionApproval,
  createExecutionRun,
  enqueueExecutionRun,
  failExecutionRunQueueItem,
  findActiveExecutionRun,
  findExecutionRunByIdempotencyKey,
  getExecutionTicketDetail,
  hasApprovedExecutionApproval,
  requeueStaleExecutionRunQueueItems,
  updateContextSnapshot,
  updateExecutionRun,
  updateExecutionRunQueueItem,
  updateExecutionTicket,
} from "./store";
import { persistContextSnapshotToWorkspace } from "./workspace";

interface StartExecutionRunInput {
  ticketId: string;
  message?: string;
  idempotencyKey?: string;
  retryOfRunId?: string;
  retryCount?: number;
}

const ACTIVE_RUN_STATUSES = new Set(["queued", "preparing_workspace", "assembling_context", "starting_agent", "running_agent", "running_validation", "waiting_approval", "publishing_changes"]);
const TERMINAL_RUN_STATUSES = new Set(["completed", "failed", "cancelled", "interrupted"]);
const DEFAULT_RUN_TIMEOUT_MS = 4 * 60 * 60 * 1000;
const DEFAULT_MAX_AUTO_FIX_RETRIES = 1;

declare global {
  var __executorFinalizingRuns: Set<string> | undefined;
  var __executorTicketLocks: Map<string, Promise<unknown>> | undefined;
}

export async function startExecutionRun(input: StartExecutionRunInput) {
  return withTicketLock(input.ticketId, () => startExecutionRunLocked(input));
}

export async function enqueueExecutionRunRequest(input: StartExecutionRunInput & { priority?: number }) {
  const detail = await getExecutionTicketDetail(input.ticketId);
  if (!detail) throw Object.assign(new Error("Execution ticket not found"), { status: 404 });
  const idempotencyKey = input.idempotencyKey || `ticket:${input.ticketId}:queued:${Date.now()}`;
  const item = await enqueueExecutionRun({
    ticketId: input.ticketId,
    message: input.message,
    idempotencyKey,
    priority: input.priority,
  });
  await updateExecutionTicket(input.ticketId, { status: "queued" });
  return { queueItem: item };
}

export async function processExecutionRunQueue(input: { limit?: number; workerId?: string } = {}) {
  const workerId = input.workerId || `executor-api:${process.pid}`;
  const limit = Math.max(1, Math.min(input.limit ?? 1, 10));
  const requeued = await requeueStaleExecutionRunQueueItems();
  const processed: Array<{ queueItemId: string; runId?: string; status: "completed" | "failed"; error?: string }> = [];

  for (let index = 0; index < limit; index += 1) {
    const item = await claimNextExecutionRunQueueItem(workerId);
    if (!item) break;
    try {
      const result = await startExecutionRun({
        ticketId: item.ticketId,
        message: item.message,
        idempotencyKey: item.idempotencyKey,
      });
      if (result.run?.id) {
        await updateExecutionRunQueueItem(item.id, { runId: result.run.id });
      }
      await completeExecutionRunQueueItem(item.id, result.run?.id);
      processed.push({ queueItemId: item.id, runId: result.run?.id, status: "completed" });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await failExecutionRunQueueItem(item.id, message);
      processed.push({ queueItemId: item.id, status: "failed", error: message });
    }
  }

  return { requeued, processed };
}

async function startExecutionRunLocked(input: StartExecutionRunInput) {
  if (input.idempotencyKey) {
    const existing = await findExecutionRunByIdempotencyKey(input.ticketId, input.idempotencyKey);
    if (existing) return { run: existing, reused: true };
  }
  const activeRun = await findActiveExecutionRun(input.ticketId);
  if (activeRun) return { run: activeRun, reused: true };

  const detail = await getExecutionTicketDetail(input.ticketId);
  if (!detail) throw Object.assign(new Error("Execution ticket not found"), { status: 404 });
  const scheduledRuntime = await scheduleRuntimeForTicket(detail.ticket);
  if (detail.ticket.agentProvider !== "pi" && !scheduledRuntime.workerId && !scheduledRuntime.cliCommand?.trim()) {
    throw Object.assign(new Error(`Provider ${detail.ticket.agentProvider} requires an agent profile with cliCommand.`), { status: 409 });
  }

  let triggerMessageId: string | undefined;
  if (input.message?.trim()) {
    const message = await addExecutionMessage({
      ticketId: input.ticketId,
      authorType: "human",
      content: input.message,
    });
    triggerMessageId = message.id;
    detail.messages.push(message);
  }

  const run = await createExecutionRun({
    ticketId: input.ticketId,
    triggerMessageId,
    idempotencyKey: input.idempotencyKey,
    retryOfRunId: input.retryOfRunId,
    retryCount: input.retryCount,
    deadlineAt: new Date(Date.now() + Number(process.env.PI_EXECUTOR_RUN_TIMEOUT_MS ?? DEFAULT_RUN_TIMEOUT_MS)).toISOString(),
  });
  await appendExecutionRunEvent({ runId: run.id, type: "run_created", message: "Execution run created." });

  const cwd = detail.ticket.repo.localPath;
  const remoteWorkerSelected = Boolean(scheduledRuntime.workerId);
  if (!cwd || (!remoteWorkerSelected && !existsSync(cwd))) {
    const reason = cwd ? `Local repository path does not exist: ${cwd}` : "Workspace path is required to start a run.";
    const failedRun = await updateExecutionRun(run.id, { status: "failed", failureReason: reason, failureCategory: "workspace_missing", finishedAt: new Date().toISOString() });
    await appendExecutionRunEvent({ runId: run.id, type: "workspace_missing", message: reason });
    await enqueueRequirementCallback({ ticket: detail.ticket, run: failedRun, eventType: "run.failed" });
    return { run: await updateExecutionRun(run.id, { status: "failed" }) };
  }

  await updateExecutionRun(run.id, { status: "preparing_workspace" });
  if (remoteWorkerSelected) {
    await updateExecutionRun(run.id, { branch: detail.ticket.repo.currentBranch ?? detail.ticket.repo.baseBranch });
    await appendExecutionRunEvent({
      runId: run.id,
      type: "workspace_prepared",
      message: `Using remote worker workspace ${scheduledRuntime.workerId}${scheduledRuntime.workspaceId ? ` / ${scheduledRuntime.workspaceId}` : ""}.`,
      payload: scheduledRuntime,
    });
  } else {
    await appendExecutionRunEvent({ runId: run.id, type: "workspace_preparing", message: "Preparing git workspace." });
    try {
      const prepared = await prepareGitWorkspace(detail.ticket, run, cwd);
      detail.ticket = await updateExecutionTicket(detail.ticket.id, {
        repo: { ...detail.ticket.repo, currentBranch: prepared.branch },
      });
      await updateExecutionRun(run.id, { branch: prepared.branch });
      await appendExecutionRunEvent({ runId: run.id, type: "workspace_prepared", message: `Using branch ${prepared.branch}.`, payload: prepared });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      const failedRun = await updateExecutionRun(run.id, { status: "failed", failureReason: reason, failureCategory: "workspace_prepare_failed", finishedAt: new Date().toISOString() });
      await appendExecutionRunEvent({ runId: run.id, type: "workspace_prepare_failed", message: reason });
      await enqueueRequirementCallback({ ticket: detail.ticket, run: failedRun, eventType: "run.failed" });
      return { run: await updateExecutionRun(run.id, { status: "failed" }) };
    }
  }

  const snapshotInput = await buildExecutionContextSnapshot({
    ticket: detail.ticket,
    messages: detail.messages,
    previousRuns: detail.runs,
    previousSnapshots: detail.snapshots,
    runId: run.id,
  });
  const snapshot = await createContextSnapshot(snapshotInput);
  await updateExecutionRun(run.id, { contextSnapshotId: snapshot.id, status: "assembling_context" });
  await appendExecutionRunEvent({ runId: run.id, type: "context_snapshot_created", message: "Context snapshot generated.", payload: { snapshotId: snapshot.id } });

  if (scheduledRuntime.workerId || scheduledRuntime.agentProfileId || scheduledRuntime.runtimePoolId) {
    await appendExecutionRunEvent({
      runId: run.id,
      type: "runtime_scheduled",
      message: scheduledRuntime.workerId
        ? `Scheduled runtime worker ${scheduledRuntime.workerId}${scheduledRuntime.workspaceId ? ` / ${scheduledRuntime.workspaceId}` : ""}.`
        : "Applied ticket agent profile settings.",
      payload: scheduledRuntime,
    });
  }

  let persistedSnapshot = snapshot;
  if (remoteWorkerSelected) {
    await appendExecutionRunEvent({ runId: run.id, type: "context_files_persisted", message: "Remote worker selected; context will be sent as session prompt." });
  } else {
    await appendExecutionRunEvent({ runId: run.id, type: "workspace_preparing", message: "Writing context snapshot files into the workspace." });
    try {
      const persistedFiles = persistContextSnapshotToWorkspace({ workspacePath: cwd, snapshot });
      persistedSnapshot = await updateContextSnapshot(snapshot.id, {
        workspaceContextPath: persistedFiles.contextPath,
        workspaceResourcesPath: persistedFiles.resourcesPath,
      });
      await appendExecutionRunEvent({
        runId: run.id,
        type: "context_files_persisted",
        message: "Context files written to .ai-dev/.",
        payload: persistedFiles,
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      const failedRun = await updateExecutionRun(run.id, { status: "failed", failureReason: reason, failureCategory: "context_failed", finishedAt: new Date().toISOString() });
      await appendExecutionRunEvent({ runId: run.id, type: "context_files_failed", message: reason });
      await enqueueRequirementCallback({ ticket: detail.ticket, run: failedRun, eventType: "run.failed" });
      return { run: await updateExecutionRun(run.id, { status: "failed" }), snapshot };
    }
  }

  const taskSession = await ensureTaskSessionForRun({
    ticket: detail.ticket,
    runId: run.id,
    cwd,
    scheduledRuntime,
  }).catch(async (error) => {
    const reason = error instanceof Error ? error.message : String(error);
    const failedRun = await updateExecutionRun(run.id, {
      status: "failed",
      failureReason: reason,
      failureCategory: "provider_not_ready",
      finishedAt: new Date().toISOString(),
    });
    await appendExecutionRunEvent({ runId: run.id, type: "task_session_failed", message: reason });
    await enqueueRequirementCallback({ ticket: detail.ticket, run: failedRun, eventType: "run.failed" });
    return null;
  });
  if (!taskSession) return { run: await updateExecutionRun(run.id, { status: "failed" }), snapshot: persistedSnapshot };
  detail.ticket = taskSession.ticket;

  if (detail.ticket.agentProvider !== "pi") {
    return startCliBackedProviderRun({
      ticketId: input.ticketId,
      runId: run.id,
      cwd,
      prompt: persistedSnapshot.generatedPrompt,
      command: scheduledRuntime.cliCommand,
      workerId: scheduledRuntime.workerId,
      workspaceId: scheduledRuntime.workspaceId,
      provider: detail.ticket.agentProvider,
      snapshot: persistedSnapshot,
    });
  }

  await updateExecutionRun(run.id, { status: "starting_agent", startedAt: new Date().toISOString() });
  await appendExecutionRunEvent({ runId: run.id, type: "agent_starting", message: "Starting Pi AgentSession." });

  const { session, realSessionId } = taskSession;
  await updateExecutionRun(run.id, { sessionId: realSessionId, status: "running_agent" });
  await appendExecutionRunEvent({ runId: run.id, type: "agent_session_started", message: `Pi session started: ${realSessionId}`, payload: { sessionId: realSessionId } });

  session.onEvent((event) => {
    void handlePiEvent(run.id, input.ticketId, event);
  });

  const result = await session.send({
    type: "prompt",
    turnId: run.id,
    ownerId: `executor:${input.ticketId}`,
    message: persistedSnapshot.generatedPrompt,
  });

  return {
    run: await updateExecutionRun(run.id, { sessionId: realSessionId, status: "running_agent" }),
    snapshot: persistedSnapshot,
    agentResult: result,
  };
}

async function ensureTaskSessionForRun(input: {
  ticket: ExecutionTicket;
  runId: string;
  cwd: string;
  scheduledRuntime: ScheduledRuntimeTarget;
}) {
  const runtime = getAgentRuntime();
  const requestedSessionId = input.ticket.primarySessionId || `executor-ticket-${input.ticket.id}`;
  const existingSession = input.ticket.primarySessionId
    ? await runtime.ensureSession(input.ticket.primarySessionId)
    : null;
  const sessionResult = existingSession
    ? { session: existingSession, realSessionId: input.ticket.primarySessionId! }
    : await runtime.startSession({
        sessionId: requestedSessionId,
        sessionFile: "",
        cwd: input.cwd,
        workerId: input.scheduledRuntime.workerId,
        workspaceId: input.scheduledRuntime.workspaceId,
        model: input.scheduledRuntime.model,
        toolNames: input.scheduledRuntime.toolNames,
      });

  let ticket = input.ticket;
  if (!ticket.primarySessionId || ticket.primarySessionId !== sessionResult.realSessionId) {
    ticket = await updateExecutionTicket(ticket.id, { primarySessionId: sessionResult.realSessionId });
  }
  if (sessionResult.session.sessionFile) {
    cacheSessionPath(sessionResult.realSessionId, sessionResult.session.sessionFile);
  }
  await updateExecutionRun(input.runId, { sessionId: sessionResult.realSessionId });
  await appendExecutionRunEvent({
    runId: input.runId,
    type: "task_session_ready",
    message: `Task session ready: ${sessionResult.realSessionId}`,
    payload: {
      sessionId: sessionResult.realSessionId,
      workerId: input.scheduledRuntime.workerId,
      workspaceId: input.scheduledRuntime.workspaceId,
    },
  });
  return { ...sessionResult, ticket };
}

async function startCliBackedProviderRun(input: {
  ticketId: string;
  runId: string;
  cwd: string;
  prompt: string;
  command?: string;
  workerId?: string;
  workspaceId?: string;
  provider: string;
  snapshot: unknown;
}) {
  const detail = await getExecutionTicketDetail(input.ticketId);
  if (!detail) throw Object.assign(new Error("Execution ticket not found"), { status: 404 });
  const command = normalizeProviderCommand(input.provider, input.command?.trim() || defaultProviderCommand(input.provider));
  if (!command) {
    const reason = `Provider ${input.provider} requires an agent profile with cliCommand.`;
    const failedRun = await updateExecutionRun(input.runId, { status: "failed", failureReason: reason, failureCategory: "provider_not_ready", finishedAt: new Date().toISOString() });
    await appendExecutionRunEvent({ runId: input.runId, type: "provider_not_ready", message: reason });
    await enqueueRequirementCallback({ ticket: detail.ticket, run: failedRun, eventType: "run.failed" });
    return { run: failedRun, snapshot: input.snapshot };
  }

  await updateExecutionRun(input.runId, { status: "running_agent", startedAt: new Date().toISOString() });
  let result;
  try {
    result = input.workerId
      ? await runRemoteCliAdapter({
          workerId: input.workerId,
          workspaceId: input.workspaceId,
          cwd: input.cwd,
          command,
          prompt: input.prompt,
          provider: input.provider,
          runId: input.runId,
        })
      : await runGenericCliAdapter({
          cwd: input.cwd,
          command,
          prompt: input.prompt,
          onEvent: (event) => {
            void appendExecutionRunEvent({ runId: input.runId, type: event.type, message: event.message, payload: { provider: input.provider, payload: event.payload } });
          },
        });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    const failedRun = await updateExecutionRun(input.runId, { status: "failed", failureReason: reason, failureCategory: "unknown", finishedAt: new Date().toISOString() });
    await appendExecutionRunEvent({ runId: input.runId, type: "generic_cli_failed", message: reason, payload: { provider: input.provider } });
    await enqueueRequirementCallback({ ticket: detail.ticket, run: failedRun, eventType: "run.failed" });
    return { run: failedRun, snapshot: input.snapshot };
  }

  if (result.exitCode !== 0) {
    const reason = result.stderr || result.stdout || `Generic CLI exited with code ${result.exitCode}.`;
    const failedRun = await updateExecutionRun(input.runId, { status: "failed", failureReason: reason, failureCategory: "unknown", finishedAt: new Date().toISOString() });
    await enqueueRequirementCallback({ ticket: detail.ticket, run: failedRun, eventType: "run.failed" });
    return { run: failedRun, snapshot: input.snapshot, agentResult: result };
  }

  if (result.stdout.trim()) {
    await addExecutionMessage({ ticketId: input.ticketId, authorType: "agent", authorName: input.provider, content: result.stdout.trim() });
  }
  await finalizeCompletedRun(input.runId, input.ticketId);
  return { run: await updateExecutionRun(input.runId, {}), snapshot: input.snapshot, agentResult: result };
}

async function runRemoteCliAdapter(input: {
  workerId: string;
  workspaceId?: string;
  cwd: string;
  command: string;
  prompt: string;
  provider: string;
  runId: string;
}) {
  await appendExecutionRunEvent({
    runId: input.runId,
    type: "generic_cli_start",
    message: `Starting ${input.provider} on worker ${input.workerId}${input.workspaceId ? ` / ${input.workspaceId}` : ""}.`,
    payload: { provider: input.provider, workerId: input.workerId, workspaceId: input.workspaceId },
  });
  const result = await getBridgeBroker().sendCommand({
    workerId: input.workerId,
    name: "run_cli",
    payload: {
      cwd: input.cwd,
      workspaceId: input.workspaceId,
      command: input.command,
      prompt: input.prompt,
    },
    timeoutMs: 4 * 60 * 60 * 1000,
  }) as { exitCode: number; stdout: string; stderr: string };
  await appendExecutionRunEvent({
    runId: input.runId,
    type: "generic_cli_end",
    message: `${input.provider} worker CLI exited with code ${result.exitCode}.`,
    payload: { provider: input.provider, workerId: input.workerId, workspaceId: input.workspaceId, result },
  });
  return result;
}

function defaultProviderCommand(provider: string): string {
  switch (provider) {
    case "codex":
      return "codex exec --skip-git-repo-check -";
    case "claude":
      return "claude -p";
    case "gemini":
      return "gemini";
    default:
      return "";
  }
}

function normalizeProviderCommand(provider: string, command: string): string {
  if (provider === "codex" && command === "codex") return defaultProviderCommand(provider);
  if (provider === "claude" && command === "claude") return defaultProviderCommand(provider);
  return command;
}

async function withTicketLock<T>(ticketId: string, fn: () => Promise<T>): Promise<T> {
  const locks = globalThis.__executorTicketLocks ??= new Map<string, Promise<unknown>>();
  const previous = locks.get(ticketId) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(fn);
  locks.set(ticketId, next);
  try {
    return await next;
  } finally {
    if (locks.get(ticketId) === next) locks.delete(ticketId);
  }
}

export async function abortExecutionRun(runId: string) {
  const detail = await findRunDetail(runId);
  if (!detail.run.sessionId) {
    const run = await updateExecutionRun(runId, { status: "cancelled", finishedAt: new Date().toISOString(), failureReason: "Cancelled before agent session started.", failureCategory: "cancelled" });
    await appendExecutionRunEvent({ runId, type: "run_cancelled", message: "Run cancelled before agent session started." });
    await enqueueRequirementCallback({ ticket: detail.detail.ticket, run, eventType: "run.cancelled" });
    return;
  }
  await getAgentRuntime().sendCommand(detail.run.sessionId, { type: "abort", turnId: runId });
  const run = await updateExecutionRun(runId, { status: "cancelled", finishedAt: new Date().toISOString(), failureCategory: "cancelled" });
  await appendExecutionRunEvent({ runId, type: "run_cancelled", message: "Abort command sent to Pi session." });
  await enqueueRequirementCallback({ ticket: detail.detail.ticket, run, eventType: "run.cancelled" });
}

export async function retryExecutionRun(runId: string) {
  const { detail, run } = await findRunDetail(runId);
  if (!TERMINAL_RUN_STATUSES.has(run.status)) throw Object.assign(new Error("Only terminal runs can be retried."), { status: 409 });
  return startExecutionRun({
    ticketId: detail.ticket.id,
    message: `Retrying run ${run.id.slice(0, 8)} after ${run.status}${run.failureReason ? `: ${run.failureReason}` : ""}`,
    retryOfRunId: run.id,
    retryCount: (run.retryCount ?? 0) + 1,
    idempotencyKey: `retry:${run.id}:${(run.retryCount ?? 0) + 1}`,
  });
}

export async function continueExecutionRunAfterApproval(runId: string) {
  const { detail, run } = await findRunDetail(runId);
  if (run.status !== "waiting_approval") return run;
  const approved = await hasApprovedExecutionApproval(run.id, "publish");
  if (!approved) throw Object.assign(new Error("Publish approval is still pending."), { status: 409 });
  await appendExecutionRunEvent({ runId, type: "approval_resumed", message: "Publish approval received. Resuming delivery." });
  await finalizeCompletedRun(run.id, detail.ticket.id);
  return await updateExecutionRun(run.id, {});
}

export async function reconcileExecutionRunsForTicket(ticketId: string) {
  const detail = await getExecutionTicketDetail(ticketId);
  if (!detail) return;
  const runtime = getAgentRuntime();
  for (const run of detail.runs) {
    if (!ACTIVE_RUN_STATUSES.has(run.status)) continue;
    if (run.deadlineAt && Date.now() > new Date(run.deadlineAt).getTime()) {
      await markRunInterrupted(run.id, "Run exceeded configured timeout.", "timeout");
      continue;
    }
    if (!run.sessionId) {
      const ageMs = Date.now() - new Date(run.updatedAt).getTime();
      if (ageMs > 60_000) {
        await markRunInterrupted(run.id, "Run did not reach an agent session and is no longer active.", "interrupted");
      }
      continue;
    }
    try {
      const state = await runtime.getState(run.sessionId);
      if (!state.running) {
        await markRunInterrupted(run.id, "Linked agent session is not active. The run can be restarted from the ticket.", "interrupted");
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      await markRunInterrupted(run.id, `Could not reconcile linked agent session: ${reason}`, "interrupted");
    }
  }
}

async function findRunDetail(runId: string) {
  const tickets = await import("./store").then((mod) => mod.listExecutionTickets());
  for (const ticket of tickets) {
    const detail = await getExecutionTicketDetail(ticket.id);
    const run = detail?.runs.find((item) => item.id === runId);
    if (detail && run) return { detail, run };
  }
  throw Object.assign(new Error("Execution run not found"), { status: 404 });
}

async function handlePiEvent(runId: string, ticketId: string, event: { type: string; [key: string]: unknown }) {
  const message = eventMessage(event);
  await appendExecutionRunEvent({ runId, type: event.type, message, payload: event });

  if (event.type === "run_end" || event.type === "agent_end") {
    await finalizeCompletedRun(runId, ticketId);
  }

  if (event.type === "run_error") {
    const failureReason = typeof event.errorMessage === "string" ? event.errorMessage : "Pi run failed.";
    const run = await updateExecutionRun(runId, { status: "failed", failureReason, failureCategory: "unknown", finishedAt: new Date().toISOString() });
    const detail = await getExecutionTicketDetail(ticketId);
    if (detail) await enqueueRequirementCallback({ ticket: detail.ticket, run, eventType: "run.failed" });
    await addExecutionMessage({ ticketId, authorType: "agent", authorName: "Pi", content: `Run failed: ${failureReason}` });
  }

  if (event.type === "run_interrupted") {
    await markRunInterrupted(runId, "Pi run was interrupted.", "interrupted");
  }
}

async function finalizeCompletedRun(runId: string, ticketId: string) {
  const finalizingRuns = globalThis.__executorFinalizingRuns ??= new Set<string>();
  if (finalizingRuns.has(runId)) return;
  finalizingRuns.add(runId);
  try {
    const { detail, run } = await findRunDetail(runId);
    if (TERMINAL_RUN_STATUSES.has(run.status)) return;
    const cwd = detail.ticket.repo.localPath;
    if (!cwd) {
      await updateExecutionRun(runId, {
        status: "failed",
        failureReason: "Local repository path is missing during delivery finalization.",
        failureCategory: "workspace_missing",
        finishedAt: new Date().toISOString(),
      });
      return;
    }
    if (detail.ticket.repo.workerId) {
      await appendExecutionRunEvent({
        runId,
        type: "validation_skipped",
        message: "Remote worker run completed; Web-side validation and publish are skipped in this version.",
        payload: { workerId: detail.ticket.repo.workerId, workspaceId: detail.ticket.repo.workspaceId },
      });
      const completed = await updateExecutionRun(runId, { status: "completed", finishedAt: new Date().toISOString() });
      await updateExecutionTicket(ticketId, { status: "completed", lastRunId: runId });
      await enqueueRequirementCallback({ ticket: detail.ticket, run: completed, eventType: "run.completed" });
      return;
    }

    await updateExecutionRun(runId, { status: "running_validation" });
    await appendExecutionRunEvent({ runId, type: "validation_started", message: "Running configured validation." });
    const validation = await runValidationCommand(cwd, detail.ticket.repo.validationCommand);
    if (validation) {
      await appendExecutionRunEvent({
        runId,
        type: validation.ok ? "validation_passed" : "validation_failed",
        message: validation.summary,
        payload: validation,
      });
      if (!validation.ok) {
        const failedRun = await updateExecutionRun(runId, {
          status: "failed",
          testSummary: validation.summary,
          changedFiles: await getChangedFiles(cwd).catch(() => []),
          failureReason: "Validation failed. Workspace changes were left in place for inspection.",
          failureCategory: "validation_failed",
          finishedAt: new Date().toISOString(),
        });
        await enqueueRequirementCallback({ ticket: detail.ticket, run: failedRun, eventType: "run.failed" });
        await addExecutionMessage({
          ticketId,
          authorType: "agent",
          authorName: "Pi",
          content: `Run finished but validation failed:\n\n${validation.summary}`,
        });
        await maybeStartValidationFixRun({
          ticketId,
          failedRun,
          validationSummary: validation.summary,
        });
        return;
      }
    } else {
      await appendExecutionRunEvent({ runId, type: "validation_skipped", message: "No validation command configured." });
    }

    if (await requiresPublishApproval(run)) {
      const approval = await createExecutionApproval({
        ticketId,
        runId,
        type: "publish",
        risk: "high",
        title: "Publish execution changes",
        message: `Approve commit/push/PR publication for ${detail.ticket.key} on branch ${run.branch ?? detail.ticket.repo.currentBranch ?? "(unknown)"}.`,
      });
      await updateExecutionRun(runId, { status: "waiting_approval", testSummary: validation?.summary });
      await appendExecutionRunEvent({ runId, type: "approval_required", message: "Publish requires approval before commit, push, and PR creation.", payload: { approvalId: approval.id } });
      return;
    }

    await updateExecutionRun(runId, { status: "publishing_changes", testSummary: validation?.summary });
    await appendExecutionRunEvent({ runId, type: "publish_started", message: "Committing and publishing git changes." });
    const publish = await publishGitChanges({
      cwd,
      ticket: detail.ticket,
      run,
      branch: run.branch ?? detail.ticket.repo.currentBranch ?? "",
      validation,
    }).catch(async (error) => {
      const reason = error instanceof Error ? error.message : String(error);
      const changedFiles = await getChangedFiles(cwd).catch(() => []);
      const failedRun = await updateExecutionRun(runId, {
        status: "failed",
        failureReason: `Publish failed: ${reason}`,
        failureCategory: "publish_failed",
        changedFiles,
        finishedAt: new Date().toISOString(),
      });
      await appendExecutionRunEvent({ runId, type: "publish_failed", message: reason });
      await enqueueRequirementCallback({ ticket: detail.ticket, run: failedRun, eventType: "run.failed" });
      await addExecutionMessage({
        ticketId,
        authorType: "agent",
        authorName: "Pi",
        content: `Run finished but publish failed: ${reason}`,
      });
      return null;
    });
    if (!publish) return;

    const completedRun = await updateExecutionRun(runId, {
      status: "completed",
      summary: publish.changedFiles.length > 0
        ? `Pi run completed with ${publish.changedFiles.length} changed file(s).`
        : "Pi run completed with no git changes.",
      commitSha: publish.commitSha,
      prUrl: publish.prUrl,
      changedFiles: publish.changedFiles,
      finishedAt: new Date().toISOString(),
    });
    await updateExecutionTicket(ticketId, {
      status: completedRun.prUrl ? "pr_created" : "completed",
      repo: {
        ...detail.ticket.repo,
        currentBranch: completedRun.branch ?? detail.ticket.repo.currentBranch,
        currentPrUrl: completedRun.prUrl ?? detail.ticket.repo.currentPrUrl,
      },
    });
    await appendExecutionRunEvent({ runId, type: "publish_completed", message: completedRun.summary ?? "Publish completed.", payload: publish });
    await enqueueRequirementCallback({
      ticket: { ...detail.ticket, repo: { ...detail.ticket.repo, currentPrUrl: completedRun.prUrl ?? detail.ticket.repo.currentPrUrl } },
      run: completedRun,
      eventType: "run.completed",
    });
    await addExecutionMessage({
      ticketId,
      authorType: "agent",
      authorName: "Pi",
      content: [
        "Run completed.",
        completedRun.commitSha ? `Commit: ${completedRun.commitSha}` : "",
        completedRun.prUrl ? `PR: ${completedRun.prUrl}` : "",
        publish.changedFiles.length > 0 ? `Changed files:\n${publish.changedFiles.map((file) => `- ${file}`).join("\n")}` : "No git changes detected.",
      ].filter(Boolean).join("\n"),
    });
  } finally {
    finalizingRuns.delete(runId);
  }
}

async function maybeStartValidationFixRun(input: {
  ticketId: string;
  failedRun: { id: string; retryCount?: number };
  validationSummary: string;
}) {
  if (process.env.PI_EXECUTOR_AUTO_FIX_ON_VALIDATION_FAILURE !== "1") return;
  const maxRetries = Number(process.env.PI_EXECUTOR_MAX_AUTO_FIX_RETRIES ?? DEFAULT_MAX_AUTO_FIX_RETRIES);
  if ((input.failedRun.retryCount ?? 0) >= maxRetries) {
    await appendExecutionRunEvent({
      runId: input.failedRun.id,
      type: "auto_fix_skipped",
      message: `Auto-fix retry limit reached (${maxRetries}).`,
    });
    return;
  }
  await appendExecutionRunEvent({
    runId: input.failedRun.id,
    type: "auto_fix_queued",
    message: "Validation failed; starting a follow-up fix run.",
  });
  await startExecutionRun({
    ticketId: input.ticketId,
    message: `Validation failed. Fix the issues and rerun validation.\n\n${input.validationSummary}`,
    retryOfRunId: input.failedRun.id,
    retryCount: (input.failedRun.retryCount ?? 0) + 1,
    idempotencyKey: `auto-fix:${input.failedRun.id}:${(input.failedRun.retryCount ?? 0) + 1}`,
  });
}

async function requiresPublishApproval(run: { id: string }): Promise<boolean> {
  if (process.env.PI_EXECUTOR_PUBLISH_REQUIRES_APPROVAL === "false") return false;
  if (await hasApprovedExecutionApproval(run.id, "publish")) return false;
  return true;
}

async function markRunInterrupted(runId: string, reason: string, category: "timeout" | "interrupted") {
  const run = await updateExecutionRun(runId, { status: "interrupted", failureReason: reason, failureCategory: category, finishedAt: new Date().toISOString() });
  const detail = await getExecutionTicketDetail(run.ticketId);
  await appendExecutionRunEvent({ runId, type: "run_interrupted", message: reason });
  if (detail) await enqueueRequirementCallback({ ticket: detail.ticket, run, eventType: "run.interrupted" });
  await addExecutionMessage({
    ticketId: run.ticketId,
    authorType: "system",
    content: `Run interrupted: ${reason}`,
  });
}

function eventMessage(event: { type: string; [key: string]: unknown }): string {
  if (typeof event.errorMessage === "string") return event.errorMessage;
  if (event.type === "run_start") return "Run accepted by Pi runtime.";
  if (event.type === "model_request_start") return "Waiting for model response.";
  if (event.type === "model_first_token") return "Model started streaming.";
  if (event.type === "tool_execution_start") {
    const toolName = typeof event.toolName === "string" ? event.toolName : "tool";
    return `Tool execution started: ${toolName}`;
  }
  if (event.type === "agent_end" || event.type === "run_end") return "Agent run ended.";
  return event.type;
}

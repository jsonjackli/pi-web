import { randomUUID } from "crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { Pool, type PoolClient } from "pg";
import { getAgentDir } from "@/lib/session-reader";
import { redactJson, redactSecrets } from "./redaction";
import type {
  AgentProvider,
  AgentProfile,
  ContextSnapshot,
  ExecutionDatabase,
  ExecutionScheduledTask,
  ExecutionApproval,
  RequirementCallbackEvent,
  RuntimePool,
  ExecutionRepositoryBinding,
  ExecutionResourceRef,
  ExecutionRun,
  ExecutionRunQueueItem,
  ExecutionRunEvent,
  ExecutionRunStatus,
  ExecutionThreadMessage,
  ExecutionTicket,
  ExecutionTicketDetail,
  ExecutionTicketStatus,
} from "./types";

const EMPTY_DB: ExecutionDatabase = {
  tickets: [],
  messages: [],
  snapshots: [],
  runs: [],
  runQueue: [],
  runEvents: [],
  callbackEvents: [],
  approvals: [],
  agentProfiles: [],
  runtimePools: [],
  scheduledTasks: [],
};

let cachedPath: string | null = null;

const POSTGRES_STATE_KEY = "default";
const POSTGRES_LOCK_KEY = 372_182_401;

declare global {
  var __piExecutorPgPool: Pool | undefined;
  var __piExecutorPgPoolUrl: string | undefined;
}

async function getExecutorDir(): Promise<string> {
  const dir = join(await getAgentDir(), "executor");
  mkdirSync(dir, { recursive: true });
  return dir;
}

async function getDbPath(): Promise<string> {
  if (!cachedPath) cachedPath = join(await getExecutorDir(), "db.json");
  return cachedPath;
}

async function readJsonDb(): Promise<ExecutionDatabase> {
  const path = await getDbPath();
  if (!existsSync(path)) return structuredClone(EMPTY_DB);
  const raw = readFileSync(path, "utf8");
  if (!raw.trim()) return structuredClone(EMPTY_DB);
  return { ...structuredClone(EMPTY_DB), ...JSON.parse(raw) } as ExecutionDatabase;
}

async function writeJsonDb(db: ExecutionDatabase): Promise<void> {
  const path = await getDbPath();
  writeFileSync(path, `${JSON.stringify(db, null, 2)}\n`, "utf8");
}

function getPostgresUrl(): string | undefined {
  return process.env.PI_EXECUTOR_DATABASE_URL || process.env.DATABASE_URL || undefined;
}

function getPostgresPool(): Pool | null {
  const connectionString = getPostgresUrl();
  if (!connectionString) return null;
  if (!globalThis.__piExecutorPgPool || globalThis.__piExecutorPgPoolUrl !== connectionString) {
    void globalThis.__piExecutorPgPool?.end().catch(() => undefined);
    globalThis.__piExecutorPgPool = new Pool({
      connectionString,
      ssl: process.env.PI_EXECUTOR_DATABASE_SSL === "1" ? { rejectUnauthorized: false } : undefined,
    });
    globalThis.__piExecutorPgPoolUrl = connectionString;
  }
  return globalThis.__piExecutorPgPool;
}

async function ensurePostgresSchema(client: Pool | PoolClient): Promise<void> {
  await client.query(`
    CREATE TABLE IF NOT EXISTS pi_executor_state (
      key text PRIMARY KEY,
      db jsonb NOT NULL,
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `);
}

function normalizeDb(value: unknown): ExecutionDatabase {
  const parsed = typeof value === "string" ? JSON.parse(value) : value;
  return { ...structuredClone(EMPTY_DB), ...(parsed ?? {}) } as ExecutionDatabase;
}

async function readPostgresDb(pool: Pool): Promise<ExecutionDatabase> {
  await ensurePostgresSchema(pool);
  const result = await pool.query("SELECT db FROM pi_executor_state WHERE key = $1", [POSTGRES_STATE_KEY]);
  if (result.rowCount) return normalizeDb(result.rows[0].db);

  const initialDb = await readJsonDb();
  await pool.query(
    "INSERT INTO pi_executor_state (key, db, updated_at) VALUES ($1, $2::jsonb, now()) ON CONFLICT (key) DO NOTHING",
    [POSTGRES_STATE_KEY, JSON.stringify(initialDb)]
  );
  const inserted = await pool.query("SELECT db FROM pi_executor_state WHERE key = $1", [POSTGRES_STATE_KEY]);
  return inserted.rowCount ? normalizeDb(inserted.rows[0].db) : initialDb;
}

async function readDb(): Promise<ExecutionDatabase> {
  const pool = getPostgresPool();
  if (!pool) return readJsonDb();
  return readPostgresDb(pool);
}

async function mutateDb<T>(fn: (db: ExecutionDatabase) => T): Promise<T> {
  const pool = getPostgresPool();
  if (pool) return mutatePostgresDb(pool, fn);

  const db = await readJsonDb();
  const result = fn(db);
  await writeJsonDb(db);
  return result;
}

async function mutatePostgresDb<T>(pool: Pool, fn: (db: ExecutionDatabase) => T): Promise<T> {
  await ensurePostgresSchema(pool);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock($1)", [POSTGRES_LOCK_KEY]);
    const selected = await client.query("SELECT db FROM pi_executor_state WHERE key = $1 FOR UPDATE", [POSTGRES_STATE_KEY]);
    let db: ExecutionDatabase;
    if (selected.rowCount) {
      db = normalizeDb(selected.rows[0].db);
    } else {
      db = await readJsonDb();
      await client.query(
        "INSERT INTO pi_executor_state (key, db, updated_at) VALUES ($1, $2::jsonb, now())",
        [POSTGRES_STATE_KEY, JSON.stringify(db)]
      );
    }
    const result = fn(db);
    await client.query(
      "UPDATE pi_executor_state SET db = $2::jsonb, updated_at = now() WHERE key = $1",
      [POSTGRES_STATE_KEY, JSON.stringify(db)]
    );
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

function nowIso(): string {
  return new Date().toISOString();
}

function shortKey(id: string): string {
  return id.replace(/-/g, "").slice(0, 8).toUpperCase();
}

function assertTicket(db: ExecutionDatabase, ticketId: string): ExecutionTicket {
  const ticket = db.tickets.find((item) => item.id === ticketId);
  if (!ticket) throw Object.assign(new Error("Execution ticket not found"), { status: 404 });
  return ticket;
}

function assertRun(db: ExecutionDatabase, runId: string): ExecutionRun {
  const run = db.runs.find((item) => item.id === runId);
  if (!run) throw Object.assign(new Error("Execution run not found"), { status: 404 });
  return run;
}

export async function listExecutionTickets(): Promise<ExecutionTicket[]> {
  const db = await readDb();
  return db.tickets.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export async function getExecutionTicketDetail(ticketId: string): Promise<ExecutionTicketDetail | null> {
  const db = await readDb();
  const ticket = db.tickets.find((item) => item.id === ticketId);
  if (!ticket) return null;
  return {
    ticket,
    messages: db.messages.filter((item) => item.ticketId === ticket.id).sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
    runs: db.runs.filter((item) => item.ticketId === ticket.id).sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    snapshots: db.snapshots.filter((item) => item.ticketId === ticket.id).sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    runEvents: db.runEvents.filter((item) => db.runs.some((run) => run.ticketId === ticket.id && run.id === item.runId)).sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
  };
}

export async function createExecutionTicket(input: {
  title: string;
  goal: string;
  acceptanceCriteria?: string;
  tenantId?: string;
  sourceRequirementId?: string;
  repo?: ExecutionRepositoryBinding;
  resourceRefs?: ExecutionResourceRef[];
  agentProvider?: AgentProvider;
  agentProfileId?: string;
  primarySessionId?: string;
}): Promise<ExecutionTicket> {
  return mutateDb((db) => {
    const id = randomUUID();
    const time = nowIso();
    const ticket: ExecutionTicket = {
      id,
      key: `EX-${shortKey(id)}`,
      tenantId: input.tenantId?.trim() || undefined,
      sourceRequirementId: input.sourceRequirementId?.trim() || undefined,
      title: input.title.trim(),
      goal: input.goal.trim(),
      acceptanceCriteria: input.acceptanceCriteria?.trim() || "",
      status: "ready",
      repo: input.repo ?? {},
      resourceRefs: input.resourceRefs ?? [],
      agentProvider: input.agentProvider ?? "pi",
      agentProfileId: input.agentProfileId?.trim() || undefined,
      primarySessionId: input.primarySessionId?.trim() || undefined,
      createdAt: time,
      updatedAt: time,
    };
    db.tickets.push(ticket);
    db.messages.push({
      id: randomUUID(),
      ticketId: id,
      authorType: "system",
      content: "Execution ticket created.",
      createdAt: time,
    });
    return ticket;
  });
}

export async function updateExecutionTicket(ticketId: string, patch: Partial<Pick<ExecutionTicket, "title" | "goal" | "acceptanceCriteria" | "status" | "repo" | "resourceRefs" | "agentProvider" | "agentProfileId" | "primarySessionId" | "lastRunId">>): Promise<ExecutionTicket> {
  return mutateDb((db) => {
    const ticket = assertTicket(db, ticketId);
    if (patch.title !== undefined) ticket.title = patch.title.trim();
    if (patch.goal !== undefined) ticket.goal = patch.goal.trim();
    if (patch.acceptanceCriteria !== undefined) ticket.acceptanceCriteria = patch.acceptanceCriteria.trim();
    if (patch.status !== undefined) ticket.status = patch.status as ExecutionTicketStatus;
    if (patch.repo !== undefined) ticket.repo = patch.repo;
    if (patch.resourceRefs !== undefined) ticket.resourceRefs = patch.resourceRefs;
    if (patch.agentProvider !== undefined) ticket.agentProvider = patch.agentProvider;
    if (patch.agentProfileId !== undefined) ticket.agentProfileId = patch.agentProfileId;
    if (patch.primarySessionId !== undefined) ticket.primarySessionId = patch.primarySessionId;
    ticket.updatedAt = nowIso();
    return ticket;
  });
}

export async function addExecutionMessage(input: {
  ticketId: string;
  authorType?: "human" | "agent" | "system";
  authorName?: string;
  content: string;
}): Promise<ExecutionThreadMessage> {
  return mutateDb((db) => {
    const ticket = assertTicket(db, input.ticketId);
    const message: ExecutionThreadMessage = {
      id: randomUUID(),
      ticketId: ticket.id,
      authorType: input.authorType ?? "human",
      authorName: input.authorName?.trim() || undefined,
      content: input.content.trim(),
      createdAt: nowIso(),
    };
    db.messages.push(message);
    ticket.updatedAt = message.createdAt;
    if (ticket.status === "completed" || ticket.status === "pr_created") ticket.status = "needs_revision";
    return message;
  });
}

export async function createContextSnapshot(snapshot: Omit<ContextSnapshot, "id" | "createdAt">): Promise<ContextSnapshot> {
  return mutateDb((db) => {
    assertTicket(db, snapshot.ticketId);
    const created: ContextSnapshot = {
      ...snapshot,
      id: randomUUID(),
      createdAt: nowIso(),
    };
    db.snapshots.push(created);
    return created;
  });
}

export async function updateContextSnapshot(snapshotId: string, patch: Partial<Pick<ContextSnapshot, "workspaceContextPath" | "workspaceResourcesPath">>): Promise<ContextSnapshot> {
  return mutateDb((db) => {
    const snapshot = db.snapshots.find((item) => item.id === snapshotId);
    if (!snapshot) throw Object.assign(new Error("Context snapshot not found"), { status: 404 });
    Object.assign(snapshot, patch);
    return snapshot;
  });
}

export async function createExecutionRun(input: {
  ticketId: string;
  triggerMessageId?: string;
  contextSnapshotId?: string;
  idempotencyKey?: string;
  retryOfRunId?: string;
  retryCount?: number;
  deadlineAt?: string;
}): Promise<ExecutionRun> {
  return mutateDb((db) => {
    const ticket = assertTicket(db, input.ticketId);
    const time = nowIso();
    const run: ExecutionRun = {
      id: randomUUID(),
      ticketId: ticket.id,
      idempotencyKey: input.idempotencyKey,
      queuedAt: time,
      deadlineAt: input.deadlineAt,
      retryOfRunId: input.retryOfRunId,
      retryCount: input.retryCount ?? 0,
      triggerMessageId: input.triggerMessageId,
      contextSnapshotId: input.contextSnapshotId,
      status: "queued",
      createdAt: time,
      updatedAt: time,
    };
    db.runs.push(run);
    ticket.status = "queued";
    ticket.lastRunId = run.id;
    ticket.updatedAt = time;
    return run;
  });
}

export async function enqueueExecutionRun(input: {
  runId?: string;
  ticketId: string;
  message?: string;
  idempotencyKey?: string;
  priority?: number;
  maxAttempts?: number;
  availableAt?: string;
}): Promise<ExecutionRunQueueItem> {
  return mutateDb((db) => {
    const existing = input.idempotencyKey
      ? db.runQueue.find((item) => item.idempotencyKey === input.idempotencyKey && (item.status === "queued" || item.status === "processing"))
      : input.runId
        ? db.runQueue.find((item) => item.runId === input.runId && (item.status === "queued" || item.status === "processing"))
        : undefined;
    if (existing) return existing;
    const time = nowIso();
    const item: ExecutionRunQueueItem = {
      id: randomUUID(),
      runId: input.runId,
      ticketId: input.ticketId,
      message: input.message,
      idempotencyKey: input.idempotencyKey,
      status: "queued",
      priority: input.priority ?? 0,
      attempts: 0,
      maxAttempts: input.maxAttempts ?? 3,
      availableAt: input.availableAt ?? time,
      createdAt: time,
      updatedAt: time,
    };
    db.runQueue.push(item);
    return item;
  });
}

export async function listExecutionRunQueue(limit = 100): Promise<ExecutionRunQueueItem[]> {
  const db = await readDb();
  return db.runQueue
    .sort((a, b) => b.priority - a.priority || a.availableAt.localeCompare(b.availableAt))
    .slice(0, limit);
}

export async function claimNextExecutionRunQueueItem(workerId: string): Promise<ExecutionRunQueueItem | null> {
  return mutateDb((db) => {
    const now = nowIso();
    const item = db.runQueue
      .filter((candidate) => candidate.status === "queued" && candidate.availableAt <= now)
      .sort((a, b) => b.priority - a.priority || a.availableAt.localeCompare(b.availableAt))[0];
    if (!item) return null;
    item.status = "processing";
    item.attempts += 1;
    item.lockedAt = now;
    item.lockedBy = workerId;
    item.updatedAt = now;
    return item;
  });
}

export async function updateExecutionRunQueueItem(queueItemId: string, patch: Partial<Pick<ExecutionRunQueueItem, "runId" | "lastError" | "availableAt">>): Promise<ExecutionRunQueueItem | null> {
  return mutateDb((db) => {
    const item = db.runQueue.find((candidate) => candidate.id === queueItemId);
    if (!item) return null;
    Object.assign(item, patch);
    item.updatedAt = nowIso();
    return item;
  });
}

export async function completeExecutionRunQueueItem(queueItemId: string, runId?: string): Promise<void> {
  await mutateDb((db) => {
    const item = db.runQueue.find((candidate) => candidate.id === queueItemId);
    if (!item) return;
    if (runId) item.runId = runId;
    item.status = "completed";
    item.lockedAt = undefined;
    item.lockedBy = undefined;
    item.updatedAt = nowIso();
  });
}

export async function failExecutionRunQueueItem(queueItemId: string, error: string, retryDelayMs = 30_000): Promise<ExecutionRunQueueItem | null> {
  return mutateDb((db) => {
    const item = db.runQueue.find((candidate) => candidate.id === queueItemId);
    if (!item) return null;
    const time = nowIso();
    item.lastError = redactSecrets(error);
    item.lockedAt = undefined;
    item.lockedBy = undefined;
    if (item.attempts >= item.maxAttempts) {
      item.status = "failed";
    } else {
      item.status = "queued";
      item.availableAt = new Date(Date.now() + retryDelayMs).toISOString();
    }
    item.updatedAt = time;
    return item;
  });
}

export async function requeueStaleExecutionRunQueueItems(staleMs = 10 * 60_000): Promise<number> {
  return mutateDb((db) => {
    const threshold = Date.now() - staleMs;
    let count = 0;
    for (const item of db.runQueue) {
      if (item.status !== "processing" || !item.lockedAt) continue;
      if (new Date(item.lockedAt).getTime() > threshold) continue;
      item.status = item.attempts >= item.maxAttempts ? "failed" : "queued";
      item.lockedAt = undefined;
      item.lockedBy = undefined;
      item.availableAt = nowIso();
      item.updatedAt = item.availableAt;
      count += 1;
    }
    return count;
  });
}

export async function findExecutionRunByIdempotencyKey(ticketId: string, idempotencyKey: string): Promise<ExecutionRun | null> {
  const db = await readDb();
  return db.runs.find((run) => run.ticketId === ticketId && run.idempotencyKey === idempotencyKey) ?? null;
}

export async function findActiveExecutionRun(ticketId: string): Promise<ExecutionRun | null> {
  const db = await readDb();
  const activeStatuses = new Set<ExecutionRunStatus>([
    "queued",
    "preparing_workspace",
    "assembling_context",
    "starting_agent",
    "running_agent",
    "running_validation",
    "waiting_approval",
    "publishing_changes",
  ]);
  return db.runs
    .filter((run) => run.ticketId === ticketId && activeStatuses.has(run.status))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] ?? null;
}

export async function updateExecutionRun(runId: string, patch: Partial<Omit<ExecutionRun, "id" | "ticketId" | "createdAt">>): Promise<ExecutionRun> {
  return mutateDb((db) => {
    const run = assertRun(db, runId);
    Object.assign(run, patch);
    run.updatedAt = nowIso();
    const ticket = assertTicket(db, run.ticketId);
    ticket.updatedAt = run.updatedAt;
    if (patch.status) {
      ticket.status = statusForTicket(patch.status);
      if (patch.status === "completed" && run.prUrl) ticket.status = "pr_created";
    }
    return run;
  });
}

export async function appendExecutionRunEvent(input: {
  runId: string;
  type: string;
  message: string;
  payload?: unknown;
}): Promise<ExecutionRunEvent> {
  return mutateDb((db) => {
    assertRun(db, input.runId);
    const event: ExecutionRunEvent = {
      id: randomUUID(),
      runId: input.runId,
      type: input.type,
      message: redactSecrets(input.message),
      payload: redactJson(input.payload),
      createdAt: nowIso(),
    };
    db.runEvents.push(event);
    return event;
  });
}

export async function createRequirementCallbackEvent(input: Omit<RequirementCallbackEvent, "id" | "attempts" | "createdAt" | "updatedAt">): Promise<RequirementCallbackEvent> {
  return mutateDb((db) => {
    const time = nowIso();
    const id = randomUUID();
    const event: RequirementCallbackEvent = {
      ...input,
      id,
      payload: redactJson({ ...input.payload, eventId: input.payload.eventId || id }),
      attempts: 0,
      createdAt: time,
      updatedAt: time,
    };
    db.callbackEvents.push(event);
    return event;
  });
}

export async function updateRequirementCallbackEvent(
  eventId: string,
  patch: Partial<Pick<RequirementCallbackEvent, "deliveryStatus" | "statusCode" | "responseBody" | "error" | "attempts">>
): Promise<RequirementCallbackEvent> {
  return mutateDb((db) => {
    const event = db.callbackEvents.find((item) => item.id === eventId);
    if (!event) throw Object.assign(new Error("Callback event not found"), { status: 404 });
    const sanitizedPatch = { ...patch };
    if (Object.prototype.hasOwnProperty.call(patch, "responseBody")) {
      sanitizedPatch.responseBody = patch.responseBody === undefined ? undefined : redactSecrets(patch.responseBody);
    }
    if (Object.prototype.hasOwnProperty.call(patch, "error")) {
      sanitizedPatch.error = patch.error === undefined ? undefined : redactSecrets(patch.error);
    }
    Object.assign(event, sanitizedPatch);
    event.updatedAt = nowIso();
    return event;
  });
}

export async function getRequirementCallbackEvent(eventId: string): Promise<RequirementCallbackEvent | null> {
  const db = await readDb();
  return db.callbackEvents.find((item) => item.id === eventId) ?? null;
}

export async function listRequirementCallbackEvents(limit = 100): Promise<RequirementCallbackEvent[]> {
  const db = await readDb();
  return db.callbackEvents
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, limit);
}

export async function getExecutionRun(runId: string): Promise<ExecutionRun | null> {
  const db = await readDb();
  return db.runs.find((item) => item.id === runId) ?? null;
}

export async function createExecutionApproval(input: Omit<ExecutionApproval, "id" | "status" | "createdAt">): Promise<ExecutionApproval> {
  return mutateDb((db) => {
    const existing = db.approvals.find((approval) => approval.runId === input.runId && approval.type === input.type && approval.status === "pending");
    if (existing) return existing;
    const approval: ExecutionApproval = {
      ...input,
      id: randomUUID(),
      status: "pending",
      createdAt: nowIso(),
    };
    db.approvals.push(approval);
    return approval;
  });
}

export async function listExecutionApprovals(status?: ExecutionApproval["status"]): Promise<ExecutionApproval[]> {
  const db = await readDb();
  const approvals = db.approvals.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return status ? approvals.filter((approval) => approval.status === status) : approvals;
}

export async function getExecutionApproval(approvalId: string): Promise<ExecutionApproval | null> {
  const db = await readDb();
  return db.approvals.find((approval) => approval.id === approvalId) ?? null;
}

export async function hasApprovedExecutionApproval(runId: string, type: ExecutionApproval["type"]): Promise<boolean> {
  const db = await readDb();
  return db.approvals.some((approval) => approval.runId === runId && approval.type === type && approval.status === "approved");
}

export async function resolveExecutionApproval(approvalId: string, approved: boolean): Promise<ExecutionApproval> {
  return mutateDb((db) => {
    const approval = db.approvals.find((item) => item.id === approvalId);
    if (!approval) throw Object.assign(new Error("Execution approval not found"), { status: 404 });
    if (approval.status === "pending") {
      approval.status = approved ? "approved" : "denied";
      approval.resolvedAt = nowIso();
    }
    return approval;
  });
}

export async function deleteExecutionTicket(ticketId: string): Promise<void> {
  await mutateDb((db) => {
    assertTicket(db, ticketId);
    const runIds = new Set(db.runs.filter((run) => run.ticketId === ticketId).map((run) => run.id));
    db.tickets = db.tickets.filter((ticket) => ticket.id !== ticketId);
    db.messages = db.messages.filter((message) => message.ticketId !== ticketId);
    db.snapshots = db.snapshots.filter((snapshot) => snapshot.ticketId !== ticketId);
    db.runs = db.runs.filter((run) => run.ticketId !== ticketId);
    db.runQueue = db.runQueue.filter((item) => item.ticketId !== ticketId);
    db.runEvents = db.runEvents.filter((event) => !runIds.has(event.runId));
    db.callbackEvents = db.callbackEvents.filter((event) => event.ticketId !== ticketId);
    db.approvals = db.approvals.filter((approval) => approval.ticketId !== ticketId);
  });
}

export async function listAgentProfiles(): Promise<AgentProfile[]> {
  const db = await readDb();
  return db.agentProfiles.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export async function upsertAgentProfile(input: Partial<AgentProfile> & Pick<AgentProfile, "name" | "provider">): Promise<AgentProfile> {
  return mutateDb((db) => {
    const time = nowIso();
    const existing = input.id ? db.agentProfiles.find((profile) => profile.id === input.id) : undefined;
    if (existing) {
      Object.assign(existing, {
        name: input.name.trim(),
        provider: input.provider,
        model: input.model,
        toolNames: input.toolNames,
        cliCommand: input.cliCommand,
        isTeamDefault: input.isTeamDefault,
        updatedAt: time,
      });
      if (existing.isTeamDefault) {
        for (const profile of db.agentProfiles) {
          if (profile.id !== existing.id && profile.provider === existing.provider) profile.isTeamDefault = false;
        }
      }
      return existing;
    }
    const profile: AgentProfile = {
      id: randomUUID(),
      name: input.name.trim(),
      provider: input.provider,
      model: input.model,
      toolNames: input.toolNames,
      cliCommand: input.cliCommand,
      isTeamDefault: input.isTeamDefault,
      createdAt: time,
      updatedAt: time,
    };
    db.agentProfiles.push(profile);
    if (profile.isTeamDefault) {
      for (const other of db.agentProfiles) {
        if (other.id !== profile.id && other.provider === profile.provider) other.isTeamDefault = false;
      }
    }
    return profile;
  });
}

export async function deleteAgentProfile(profileId: string): Promise<void> {
  await mutateDb((db) => {
    db.agentProfiles = db.agentProfiles.filter((profile) => profile.id !== profileId);
  });
}

export async function listRuntimePools(): Promise<RuntimePool[]> {
  const db = await readDb();
  return db.runtimePools.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export async function upsertRuntimePool(input: Partial<RuntimePool> & Pick<RuntimePool, "name">): Promise<RuntimePool> {
  return mutateDb((db) => {
    const time = nowIso();
    const existing = input.id ? db.runtimePools.find((pool) => pool.id === input.id) : undefined;
    if (existing) {
      Object.assign(existing, {
        name: input.name.trim(),
        provider: input.provider,
        workspaceIds: input.workspaceIds ?? [],
        workerIds: input.workerIds ?? [],
        policyLevel: input.policyLevel ?? "team-default",
        enabled: input.enabled ?? true,
        updatedAt: time,
      });
      return existing;
    }
    const pool: RuntimePool = {
      id: randomUUID(),
      name: input.name.trim(),
      provider: input.provider,
      workspaceIds: input.workspaceIds ?? [],
      workerIds: input.workerIds ?? [],
      policyLevel: input.policyLevel ?? "team-default",
      enabled: input.enabled ?? true,
      createdAt: time,
      updatedAt: time,
    };
    db.runtimePools.push(pool);
    return pool;
  });
}

export async function deleteRuntimePool(poolId: string): Promise<void> {
  await mutateDb((db) => {
    db.runtimePools = db.runtimePools.filter((pool) => pool.id !== poolId);
  });
}

export async function listScheduledTasks(): Promise<ExecutionScheduledTask[]> {
  const db = await readDb();
  return db.scheduledTasks.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export async function upsertScheduledTask(input: Partial<ExecutionScheduledTask> & Pick<ExecutionScheduledTask, "name" | "kind" | "prompt">): Promise<ExecutionScheduledTask> {
  return mutateDb((db) => {
    const time = nowIso();
    const existing = input.id ? db.scheduledTasks.find((task) => task.id === input.id) : undefined;
    if (existing) {
      Object.assign(existing, {
        name: input.name.trim(),
        kind: input.kind,
        enabled: input.enabled ?? true,
        cron: input.cron,
        repo: input.repo,
        prompt: input.prompt.trim(),
        nextRunAt: input.nextRunAt,
        updatedAt: time,
      });
      return existing;
    }
    const task: ExecutionScheduledTask = {
      id: randomUUID(),
      name: input.name.trim(),
      kind: input.kind,
      enabled: input.enabled ?? true,
      cron: input.cron,
      repo: input.repo,
      prompt: input.prompt.trim(),
      nextRunAt: input.nextRunAt,
      createdAt: time,
      updatedAt: time,
    };
    db.scheduledTasks.push(task);
    return task;
  });
}

export async function deleteScheduledTask(taskId: string): Promise<void> {
  await mutateDb((db) => {
    db.scheduledTasks = db.scheduledTasks.filter((task) => task.id !== taskId);
  });
}

function statusForTicket(status: ExecutionRunStatus): ExecutionTicketStatus {
  if (status === "queued") return "queued";
  if (status === "waiting_approval") return "waiting_approval";
  if (status === "completed") return "completed";
  if (status === "failed") return "failed";
  if (status === "cancelled") return "cancelled";
  if (status === "interrupted") return "blocked";
  return "running";
}

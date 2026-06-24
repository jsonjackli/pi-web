export const EXECUTION_TICKET_STATUSES = [
  "draft",
  "ready",
  "queued",
  "running",
  "waiting_approval",
  "pr_created",
  "needs_revision",
  "blocked",
  "completed",
  "failed",
  "cancelled",
  "archived",
] as const;

export const EXECUTION_RUN_STATUSES = [
  "queued",
  "preparing_workspace",
  "assembling_context",
  "starting_agent",
  "running_agent",
  "running_validation",
  "waiting_approval",
  "publishing_changes",
  "completed",
  "failed",
  "cancelled",
  "interrupted",
] as const;

export type ExecutionTicketStatus = typeof EXECUTION_TICKET_STATUSES[number];
export type ExecutionRunStatus = typeof EXECUTION_RUN_STATUSES[number];
export type ExecutionActorType = "human" | "agent" | "system";
export type AgentProvider = "pi" | "codex" | "claude" | "gemini" | "generic-cli";
export type ExecutionFailureCategory =
  | "provider_not_ready"
  | "workspace_missing"
  | "workspace_prepare_failed"
  | "context_failed"
  | "validation_failed"
  | "publish_failed"
  | "approval_denied"
  | "timeout"
  | "interrupted"
  | "cancelled"
  | "unknown";

export interface ExecutionResourceRef {
  id: string;
  type: "requirement" | "knowledge" | "prototype" | "document" | "repository" | "other";
  title: string;
  url?: string;
  description?: string;
}

export interface ExecutionFetchedResource {
  refId: string;
  type: ExecutionResourceRef["type"];
  title: string;
  url?: string;
  fetchedAt: string;
  status: "fetched" | "skipped" | "failed";
  contentType?: string;
  content?: string;
  error?: string;
  truncated?: boolean;
}

export interface ContextSnapshotDiff {
  previousSnapshotId?: string;
  changedFields: string[];
  addedResourceIds: string[];
  removedResourceIds: string[];
}

export interface ExecutionRepositoryBinding {
  repoUrl?: string;
  localPath?: string;
  workerId?: string;
  workspaceId?: string;
  workspaceName?: string;
  baseBranch?: string;
  currentBranch?: string;
  currentPrUrl?: string;
  validationCommand?: string;
}

export interface ExecutionTicket {
  id: string;
  key: string;
  tenantId?: string;
  sourceRequirementId?: string;
  title: string;
  goal: string;
  acceptanceCriteria: string;
  status: ExecutionTicketStatus;
  repo: ExecutionRepositoryBinding;
  resourceRefs: ExecutionResourceRef[];
  agentProvider: AgentProvider;
  agentProfileId?: string;
  primarySessionId?: string;
  createdAt: string;
  updatedAt: string;
  lastRunId?: string;
}

export interface AgentProfile {
  id: string;
  name: string;
  provider: AgentProvider;
  model?: { provider: string; modelId: string };
  toolNames?: string[];
  cliCommand?: string;
  isTeamDefault?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface RuntimePool {
  id: string;
  name: string;
  provider?: AgentProvider;
  workspaceIds: string[];
  workerIds: string[];
  policyLevel: "local-dev" | "team-default" | "locked-down";
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ExecutionScheduledTask {
  id: string;
  name: string;
  kind: "maintenance" | "canary" | "review" | "custom";
  enabled: boolean;
  cron?: string;
  repo?: ExecutionRepositoryBinding;
  prompt: string;
  lastRunAt?: string;
  nextRunAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ExecutionThreadMessage {
  id: string;
  ticketId: string;
  authorType: ExecutionActorType;
  authorName?: string;
  content: string;
  createdAt: string;
}

export interface ContextSnapshot {
  id: string;
  ticketId: string;
  runId?: string;
  requirementSummary: string;
  acceptanceCriteria: string;
  resourceRefs: ExecutionResourceRef[];
  fetchedResources: ExecutionFetchedResource[];
  recentThreadMessages: ExecutionThreadMessage[];
  historicalSummary: string;
  previousRunSummary?: string;
  diff?: ContextSnapshotDiff;
  generatedPrompt: string;
  contextMarkdown: string;
  resourcesJson: string;
  workspaceContextPath?: string;
  workspaceResourcesPath?: string;
  createdAt: string;
}

export interface ExecutionRunEvent {
  id: string;
  runId: string;
  type: string;
  message: string;
  payload?: unknown;
  createdAt: string;
}

export interface RequirementCallbackEvent {
  id: string;
  eventType: "run.completed" | "run.failed" | "run.interrupted" | "run.cancelled";
  ticketId: string;
  ticketKey: string;
  tenantId?: string;
  sourceRequirementId?: string;
  runId: string;
  status: ExecutionRunStatus;
  payload: {
    eventId: string;
    eventType: RequirementCallbackEvent["eventType"];
    ticketId: string;
    ticketKey: string;
    tenantId?: string;
    sourceRequirementId?: string;
    runId: string;
    status: ExecutionRunStatus;
    summary?: string;
    prUrl?: string;
    commitSha?: string;
    failureReason?: string;
    occurredAt: string;
  };
  statusCode?: number;
  responseBody?: string;
  error?: string;
  deliveryStatus: "pending" | "sent" | "failed" | "skipped";
  attempts: number;
  createdAt: string;
  updatedAt: string;
}

export interface ExecutionApproval {
  id: string;
  ticketId: string;
  runId: string;
  type: "publish";
  risk: "low" | "medium" | "high";
  title: string;
  message: string;
  status: "pending" | "approved" | "denied";
  createdAt: string;
  resolvedAt?: string;
}

export interface ExecutionRun {
  id: string;
  ticketId: string;
  status: ExecutionRunStatus;
  idempotencyKey?: string;
  queuedAt?: string;
  deadlineAt?: string;
  retryOfRunId?: string;
  retryCount?: number;
  triggerMessageId?: string;
  contextSnapshotId?: string;
  sessionId?: string;
  branch?: string;
  commitSha?: string;
  prUrl?: string;
  testSummary?: string;
  changedFiles?: string[];
  failureReason?: string;
  failureCategory?: ExecutionFailureCategory;
  summary?: string;
  startedAt?: string;
  finishedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ExecutionRunQueueItem {
  id: string;
  runId?: string;
  ticketId: string;
  message?: string;
  idempotencyKey?: string;
  status: "queued" | "processing" | "completed" | "failed" | "cancelled";
  priority: number;
  attempts: number;
  maxAttempts: number;
  availableAt: string;
  lockedAt?: string;
  lockedBy?: string;
  lastError?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ExecutionDatabase {
  tickets: ExecutionTicket[];
  messages: ExecutionThreadMessage[];
  snapshots: ContextSnapshot[];
  runs: ExecutionRun[];
  runQueue: ExecutionRunQueueItem[];
  runEvents: ExecutionRunEvent[];
  callbackEvents: RequirementCallbackEvent[];
  approvals: ExecutionApproval[];
  agentProfiles: AgentProfile[];
  runtimePools: RuntimePool[];
  scheduledTasks: ExecutionScheduledTask[];
}

export interface ExecutionTicketDetail {
  ticket: ExecutionTicket;
  messages: ExecutionThreadMessage[];
  runs: ExecutionRun[];
  snapshots: ContextSnapshot[];
  runEvents: ExecutionRunEvent[];
}

import { fetchExecutionResources } from "./resources";
import { redactSecrets } from "./redaction";
import type { ContextSnapshot, ContextSnapshotDiff, ExecutionRun, ExecutionThreadMessage, ExecutionTicket } from "./types";

const MAX_HISTORICAL_SUMMARY_CHARS = 4_000;
const MAX_RECENT_MESSAGE_CHARS = 1_200;
const MAX_RESOURCE_CONTEXT_CHARS = 3_000;

export async function buildExecutionContextSnapshot(input: {
  ticket: ExecutionTicket;
  messages: ExecutionThreadMessage[];
  previousRuns: ExecutionRun[];
  previousSnapshots?: ContextSnapshot[];
  runId?: string;
}): Promise<Omit<ContextSnapshot, "id" | "createdAt">> {
  const { ticket, runId } = input;
  const messages = [...input.messages].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const recentThreadMessages = messages.slice(-8).map((message) => ({
    ...message,
    content: compactText(message.content, MAX_RECENT_MESSAGE_CHARS),
  }));
  const historicalMessages = messages.slice(0, Math.max(0, messages.length - recentThreadMessages.length));
  const previousRun = input.previousRuns
    .filter((run) => run.summary || run.failureReason || run.prUrl)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  const previousSnapshot = input.previousSnapshots?.[0];
  const fetchedResources = await fetchExecutionResources(ticket.resourceRefs);

  const historicalSummary = historicalMessages.length === 0
    ? "No older discussion yet."
    : compactText(historicalMessages.map((message) => `${message.authorType}: ${message.content}`).join("\n"), MAX_HISTORICAL_SUMMARY_CHARS, "tail");

  const previousRunSummary = previousRun
    ? [
        `Last run status: ${previousRun.status}`,
        previousRun.summary ? `Summary: ${previousRun.summary}` : "",
        previousRun.failureReason ? `Failure: ${previousRun.failureReason}` : "",
        previousRun.prUrl ? `PR: ${previousRun.prUrl}` : "",
      ].filter(Boolean).join("\n")
    : undefined;

  const diff = buildSnapshotDiff(previousSnapshot, {
    requirementSummary: `${ticket.title}\n\n${ticket.goal}`,
    acceptanceCriteria: ticket.acceptanceCriteria,
    resourceRefs: ticket.resourceRefs,
  });

  const resourcesJson = redactSecrets(JSON.stringify({
    ticket: {
      id: ticket.id,
      key: ticket.key,
      sourceRequirementId: ticket.sourceRequirementId,
      title: ticket.title,
    },
    repo: ticket.repo,
    resources: ticket.resourceRefs,
    fetchedResources,
    diff,
  }, null, 2));

  const contextMarkdown = [
    `# AI Development Execution Context`,
    ``,
    `## Ticket`,
    `- Key: ${ticket.key}`,
    `- Title: ${ticket.title}`,
    ticket.sourceRequirementId ? `- Requirement: ${ticket.sourceRequirementId}` : "",
    ``,
    `## Goal`,
    ticket.goal || "(not provided)",
    ``,
    `## Acceptance Criteria`,
    ticket.acceptanceCriteria || "(not provided)",
    ``,
    `## Repository`,
    `- URL: ${ticket.repo.repoUrl || "(not provided)"}`,
    `- Local path: ${ticket.repo.localPath || "(not provided)"}`,
    `- Base branch: ${ticket.repo.baseBranch || "(not provided)"}`,
    `- Current branch: ${ticket.repo.currentBranch || "(not created yet)"}`,
    `- Current PR: ${ticket.repo.currentPrUrl || "(not created yet)"}`,
    ticket.repo.validationCommand ? `- Validation: ${ticket.repo.validationCommand}` : "",
    ``,
    `## Resources`,
    ticket.resourceRefs.length > 0
      ? ticket.resourceRefs.map((resource) => `- [${resource.type}] ${resource.title}${resource.url ? ` (${resource.url})` : ""}${resource.description ? `: ${resource.description}` : ""}`).join("\n")
      : "(no external resources attached)",
    ``,
    `## Fetched Resource Contents`,
    fetchedResources.length > 0
      ? fetchedResources.map((resource) => formatFetchedResource(resource.title, resource.status, resource.content, resource.error, resource.truncated)).join("\n\n")
      : "(no fetched resources)",
    ``,
    `## Historical Discussion Summary`,
    historicalSummary,
    ``,
    `## Recent Discussion`,
    recentThreadMessages.length > 0
      ? recentThreadMessages.map((message) => `- ${message.authorType}${message.authorName ? `/${message.authorName}` : ""}: ${message.content}`).join("\n")
      : "(no recent discussion)",
    ``,
    `## Previous Run`,
    previousRunSummary || "(no previous run)",
  ].filter((line) => line !== "").join("\n");

  const redactedContextMarkdown = redactSecrets(contextMarkdown);
  const generatedPrompt = redactSecrets([
    redactedContextMarkdown,
    ``,
    `## Instructions`,
    `You are executing this development ticket. Work inside the repository/workspace when available.`,
    `Make focused code changes that satisfy the goal and acceptance criteria.`,
    `Keep unrelated files untouched. Report blockers clearly if required information or access is missing.`,
    `When finished, summarize what changed and what validation was performed.`,
  ].join("\n"));

  return {
    ticketId: ticket.id,
    runId,
    requirementSummary: `${ticket.title}\n\n${ticket.goal}`,
    acceptanceCriteria: ticket.acceptanceCriteria,
    resourceRefs: ticket.resourceRefs,
    recentThreadMessages,
    historicalSummary,
    previousRunSummary,
    fetchedResources,
    diff,
    generatedPrompt,
    contextMarkdown: redactedContextMarkdown,
    resourcesJson,
  };
}

function compactText(value: string, maxChars: number, mode: "head" | "tail" = "head"): string {
  if (value.length <= maxChars) return value;
  const marker = "\n...[truncated]...\n";
  if (mode === "tail") return `${marker}${value.slice(-maxChars)}`;
  return `${value.slice(0, maxChars)}${marker}`;
}

function formatFetchedResource(title: string, status: string, content?: string, error?: string, truncated?: boolean): string {
  if (status !== "fetched") return `### ${title}\nStatus: ${status}${error ? `\nReason: ${error}` : ""}`;
  return [
    `### ${title}`,
    truncated ? "_Content truncated to fit snapshot budget._" : "",
    "```text",
    compactText(content ?? "", MAX_RESOURCE_CONTEXT_CHARS),
    "```",
  ].filter(Boolean).join("\n");
}

function buildSnapshotDiff(
  previous: ContextSnapshot | undefined,
  current: Pick<ContextSnapshot, "requirementSummary" | "acceptanceCriteria" | "resourceRefs">
): ContextSnapshotDiff {
  if (!previous) {
    return {
      changedFields: ["initial_snapshot"],
      addedResourceIds: current.resourceRefs.map((resource) => resource.id),
      removedResourceIds: [],
    };
  }

  const changedFields: string[] = [];
  if (previous.requirementSummary !== current.requirementSummary) changedFields.push("requirementSummary");
  if (previous.acceptanceCriteria !== current.acceptanceCriteria) changedFields.push("acceptanceCriteria");

  const previousResourceIds = new Set(previous.resourceRefs.map((resource) => resource.id));
  const currentResourceIds = new Set(current.resourceRefs.map((resource) => resource.id));
  const addedResourceIds = current.resourceRefs.filter((resource) => !previousResourceIds.has(resource.id)).map((resource) => resource.id);
  const removedResourceIds = previous.resourceRefs.filter((resource) => !currentResourceIds.has(resource.id)).map((resource) => resource.id);
  if (addedResourceIds.length > 0 || removedResourceIds.length > 0) changedFields.push("resourceRefs");

  return {
    previousSnapshotId: previous.id,
    changedFields,
    addedResourceIds,
    removedResourceIds,
  };
}

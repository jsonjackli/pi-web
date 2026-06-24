import { listExecutionTickets } from "./store";
import type { ExecutionTicket } from "./types";

export async function buildExecutorMetrics() {
  const tickets = await listExecutionTickets();
  const byStatus = tickets.reduce<Record<string, number>>((acc, ticket) => {
    acc[ticket.status] = (acc[ticket.status] ?? 0) + 1;
    return acc;
  }, {});
  return {
    totalTickets: tickets.length,
    byStatus,
    completionRate: tickets.length === 0 ? 0 : (byStatus.completed ?? 0) / tickets.length,
    prRate: tickets.length === 0 ? 0 : (byStatus.pr_created ?? 0) / tickets.length,
  };
}

export async function searchExecutorKnowledge(query: string): Promise<ExecutionTicket[]> {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return [];
  const tickets = await listExecutionTickets();
  return tickets.filter((ticket) => [
    ticket.key,
    ticket.title,
    ticket.goal,
    ticket.acceptanceCriteria,
    ticket.sourceRequirementId,
    ticket.repo.repoUrl,
    ticket.repo.localPath,
    ...ticket.resourceRefs.map((resource) => `${resource.title} ${resource.description ?? ""} ${resource.url ?? ""}`),
  ].join(" ").toLowerCase().includes(normalized));
}

export function suggestExecutionTickets(input: {
  title: string;
  description: string;
  acceptanceCriteria?: string;
}): Array<{ title: string; goal: string; acceptanceCriteria: string }> {
  const chunks = input.description
    .split(/\n\s*(?:#{1,3}\s+|[-*]\s+|\d+\.\s+)/)
    .map((chunk) => chunk.trim())
    .filter((chunk) => chunk.length > 40)
    .slice(0, 8);
  const fallback = chunks.length > 0 ? chunks : [input.description.trim()].filter(Boolean);
  return fallback.map((chunk, index) => ({
    title: fallback.length === 1 ? input.title : `${input.title} (${index + 1})`,
    goal: chunk,
    acceptanceCriteria: input.acceptanceCriteria?.trim() || "Implementation satisfies the described requirement and passes configured validation.",
  }));
}

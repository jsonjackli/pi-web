import { listExecutionTickets, getExecutionTicketDetail } from "./store";

export async function extractSuccessfulPatternsAsSkill(): Promise<string> {
  const tickets = await listExecutionTickets();
  const successful = tickets.filter((ticket) => ticket.status === "completed" || ticket.status === "pr_created").slice(0, 12);
  const sections: string[] = [
    "# AI Executor Successful Delivery Patterns",
    "",
    "Use this generated skill note to repeat patterns that worked in prior execution tickets.",
    "",
  ];

  for (const ticket of successful) {
    const detail = await getExecutionTicketDetail(ticket.id);
    const latestRun = detail?.runs[0];
    sections.push(
      `## ${ticket.key}: ${ticket.title}`,
      "",
      `Goal: ${ticket.goal || "(not recorded)"}`,
      "",
      `Acceptance: ${ticket.acceptanceCriteria || "(not recorded)"}`,
      "",
      latestRun?.summary ? `Outcome: ${latestRun.summary}` : "Outcome: completed.",
      latestRun?.testSummary ? `Validation: ${latestRun.testSummary.slice(0, 1000)}` : "Validation: not recorded.",
      latestRun?.changedFiles?.length ? `Changed files: ${latestRun.changedFiles.join(", ")}` : "Changed files: not recorded.",
      "",
    );
  }

  if (successful.length === 0) sections.push("No successful execution tickets yet.");
  return sections.join("\n");
}

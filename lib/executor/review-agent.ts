import { execFile } from "child_process";
import { promisify } from "util";
import type { ExecutionRun, ExecutionTicket } from "./types";

const execFileAsync = promisify(execFile);

export async function commentReviewOnPullRequest(input: {
  cwd: string;
  ticket: ExecutionTicket;
  run: ExecutionRun;
}): Promise<{ ok: boolean; body: string; error?: string }> {
  if (!input.run.prUrl) throw new Error("Run does not have a PR URL.");
  const body = buildReviewBody(input.ticket, input.run);
  try {
    await execFileAsync("gh", ["pr", "comment", input.run.prUrl, "--body", body], {
      cwd: input.cwd,
      timeout: 120_000,
      maxBuffer: 1024 * 1024,
    });
    return { ok: true, body };
  } catch (error) {
    return { ok: false, body, error: error instanceof Error ? error.message : String(error) };
  }
}

function buildReviewBody(ticket: ExecutionTicket, run: ExecutionRun): string {
  return [
    "## AI Executor Review",
    "",
    `Ticket: ${ticket.key} - ${ticket.title}`,
    run.summary ? `Run summary: ${run.summary}` : "",
    run.testSummary ? `Validation:\n\n\`\`\`text\n${run.testSummary}\n\`\`\`` : "Validation: not recorded.",
    run.changedFiles?.length ? `Changed files:\n${run.changedFiles.map((file) => `- ${file}`).join("\n")}` : "Changed files: none recorded.",
    "",
    "Review focus:",
    "- Confirm the acceptance criteria are covered.",
    "- Inspect validation output and changed files before merge.",
    "- Check that generated context files do not leak sensitive information.",
  ].filter(Boolean).join("\n");
}

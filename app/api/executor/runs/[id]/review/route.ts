import { NextResponse } from "next/server";
import { requireExecutorRole } from "@/lib/executor/auth";
import { commentReviewOnPullRequest } from "@/lib/executor/review-agent";
import { appendExecutionRunEvent, listExecutionTickets, getExecutionTicketDetail } from "@/lib/executor/store";

export const dynamic = "force-dynamic";

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const forbidden = requireExecutorRole(req, "maintainer");
    if (forbidden) return forbidden;
    const { id } = await params;
    const found = await findRun(id);
    if (!found) return NextResponse.json({ error: "Execution run not found" }, { status: 404 });
    const cwd = found.ticket.repo.localPath;
    if (!cwd) return NextResponse.json({ error: "Local repository path is required for PR review comments." }, { status: 400 });
    const result = await commentReviewOnPullRequest({ cwd, ticket: found.ticket, run: found.run });
    await appendExecutionRunEvent({
      runId: found.run.id,
      type: result.ok ? "review_comment_created" : "review_comment_failed",
      message: result.ok ? "Review agent commented on the PR." : result.error ?? "Review agent failed.",
      payload: result,
    });
    return NextResponse.json({ review: result });
  } catch (error) {
    const status = typeof (error as { status?: unknown }).status === "number" ? (error as { status: number }).status : 500;
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status });
  }
}

async function findRun(runId: string) {
  const tickets = await listExecutionTickets();
  for (const ticket of tickets) {
    const detail = await getExecutionTicketDetail(ticket.id);
    const run = detail?.runs.find((item) => item.id === runId);
    if (run) return { ticket, run };
  }
  return null;
}

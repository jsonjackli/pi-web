import { NextResponse } from "next/server";
import { enqueueRequirementCallback } from "@/lib/executor/callbacks";
import { requireExecutorRole } from "@/lib/executor/auth";
import { continueExecutionRunAfterApproval } from "@/lib/executor/runner";
import { appendExecutionRunEvent, getExecutionTicketDetail, resolveExecutionApproval, updateExecutionRun } from "@/lib/executor/store";

export const dynamic = "force-dynamic";

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const forbidden = requireExecutorRole(req, "maintainer");
    if (forbidden) return forbidden;
    const { id } = await params;
    const body = await req.json().catch(() => ({})) as { approved?: boolean };
    const approval = await resolveExecutionApproval(id, Boolean(body.approved));
    if (approval.status === "approved") await continueExecutionRunAfterApproval(approval.runId);
    if (approval.status === "denied") {
      const run = await updateExecutionRun(approval.runId, {
        status: "failed",
        failureReason: "Publish approval denied.",
        failureCategory: "approval_denied",
        finishedAt: new Date().toISOString(),
      });
      await appendExecutionRunEvent({ runId: approval.runId, type: "approval_denied", message: "Publish approval denied." });
      const detail = await getExecutionTicketDetail(approval.ticketId);
      if (detail) await enqueueRequirementCallback({ ticket: detail.ticket, run, eventType: "run.failed" });
    }
    return NextResponse.json({ approval });
  } catch (error) {
    const status = typeof (error as { status?: unknown }).status === "number" ? (error as { status: number }).status : 500;
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status });
  }
}

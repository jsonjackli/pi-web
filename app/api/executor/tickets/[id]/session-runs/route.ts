import { NextResponse } from "next/server";
import { requireExecutorRole } from "@/lib/executor/auth";
import { startExecutionRun } from "@/lib/executor/runner";
import { getExecutionTicketDetail } from "@/lib/executor/store";

export const dynamic = "force-dynamic";

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const forbidden = requireExecutorRole(req, "developer");
    if (forbidden) return forbidden;
    const { id } = await params;
    const body = await req.json().catch(() => ({})) as { message?: string; idempotencyKey?: string };
    const result = await startExecutionRun({
      ticketId: id,
      message: body.message,
      idempotencyKey: body.idempotencyKey || req.headers.get("idempotency-key") || undefined,
    });
    const detail = await getExecutionTicketDetail(id);
    return NextResponse.json({
      ticket: detail?.ticket,
      run: result.run,
      sessionId: result.run?.sessionId ?? detail?.ticket.primarySessionId ?? null,
      reused: "reused" in result ? result.reused : false,
    });
  } catch (error) {
    const status = typeof (error as { status?: unknown }).status === "number" ? (error as { status: number }).status : 500;
    return NextResponse.json(errorResponse(error), { status });
  }
}

function errorResponse(error: unknown) {
  return { error: error instanceof Error ? error.message : String(error) };
}

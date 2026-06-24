import { NextResponse } from "next/server";
import { requireExecutorRole } from "@/lib/executor/auth";
import { enqueueExecutionRunRequest, startExecutionRun } from "@/lib/executor/runner";

export const dynamic = "force-dynamic";

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const forbidden = requireExecutorRole(req, "developer");
    if (forbidden) return forbidden;
    const { id } = await params;
    const body = await req.json().catch(() => ({})) as { message?: string; idempotencyKey?: string; priority?: number; queueOnly?: boolean };
    const idempotencyKey = body.idempotencyKey || req.headers.get("idempotency-key") || undefined;
    if (body.queueOnly) {
      const result = await enqueueExecutionRunRequest({
        ticketId: id,
        message: body.message,
        idempotencyKey,
        priority: body.priority,
      });
      return NextResponse.json(result);
    }
    const result = await startExecutionRun({
      ticketId: id,
      message: body.message,
      idempotencyKey,
    });
    return NextResponse.json(result);
  } catch (error) {
    const status = typeof (error as { status?: unknown }).status === "number" ? (error as { status: number }).status : 500;
    return NextResponse.json(errorResponse(error), { status });
  }
}

function errorResponse(error: unknown) {
  return { error: error instanceof Error ? error.message : String(error) };
}

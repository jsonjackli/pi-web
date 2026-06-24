import { NextResponse } from "next/server";
import { requireExecutorRole } from "@/lib/executor/auth";
import { abortExecutionRun } from "@/lib/executor/runner";

export const dynamic = "force-dynamic";

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const forbidden = requireExecutorRole(req, "developer");
    if (forbidden) return forbidden;
    const { id } = await params;
    await abortExecutionRun(id);
    return NextResponse.json({ ok: true });
  } catch (error) {
    const status = typeof (error as { status?: unknown }).status === "number" ? (error as { status: number }).status : 500;
    return NextResponse.json(errorResponse(error), { status });
  }
}

function errorResponse(error: unknown) {
  return { error: error instanceof Error ? error.message : String(error) };
}

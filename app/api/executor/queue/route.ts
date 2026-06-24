import { NextResponse } from "next/server";
import { requireExecutorRole } from "@/lib/executor/auth";
import { processExecutionRunQueue } from "@/lib/executor/runner";
import { listExecutionRunQueue } from "@/lib/executor/store";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    const forbidden = requireExecutorRole(req, "developer");
    if (forbidden) return forbidden;
    const { searchParams } = new URL(req.url);
    const limit = Number(searchParams.get("limit") ?? 100);
    return NextResponse.json({ queue: await listExecutionRunQueue(limit) });
  } catch (error) {
    return NextResponse.json(errorResponse(error), { status: 500 });
  }
}

export async function POST(req: Request) {
  try {
    const forbidden = requireExecutorRole(req, "developer");
    if (forbidden) return forbidden;
    const body = await req.json().catch(() => ({})) as { limit?: number; workerId?: string };
    const result = await processExecutionRunQueue({
      limit: body.limit,
      workerId: body.workerId,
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

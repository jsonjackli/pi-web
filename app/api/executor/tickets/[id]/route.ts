import { NextResponse } from "next/server";
import { requireExecutorRole } from "@/lib/executor/auth";
import { deleteExecutionTicket, getExecutionTicketDetail, updateExecutionTicket } from "@/lib/executor/store";
import { reconcileExecutionRunsForTicket } from "@/lib/executor/runner";

export const dynamic = "force-dynamic";

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const forbidden = requireExecutorRole(req, "viewer");
    if (forbidden) return forbidden;
    const { id } = await params;
    await reconcileExecutionRunsForTicket(id);
    const detail = await getExecutionTicketDetail(id);
    if (!detail) return NextResponse.json({ error: "Execution ticket not found" }, { status: 404 });
    return NextResponse.json(detail);
  } catch (error) {
    return NextResponse.json(errorResponse(error), { status: 500 });
  }
}

export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const forbidden = requireExecutorRole(req, "developer");
    if (forbidden) return forbidden;
    const { id } = await params;
    const body = await req.json().catch(() => ({}));
    const ticket = await updateExecutionTicket(id, body);
    return NextResponse.json({ ticket });
  } catch (error) {
    const status = typeof (error as { status?: unknown }).status === "number" ? (error as { status: number }).status : 500;
    return NextResponse.json(errorResponse(error), { status });
  }
}

export async function DELETE(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const forbidden = requireExecutorRole(req, "maintainer");
    if (forbidden) return forbidden;
    const { id } = await params;
    await deleteExecutionTicket(id);
    return NextResponse.json({ ok: true });
  } catch (error) {
    const status = typeof (error as { status?: unknown }).status === "number" ? (error as { status: number }).status : 500;
    return NextResponse.json(errorResponse(error), { status });
  }
}

function errorResponse(error: unknown) {
  return { error: error instanceof Error ? error.message : String(error) };
}

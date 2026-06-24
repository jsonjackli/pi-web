import { NextResponse } from "next/server";
import { requireExecutorRole } from "@/lib/executor/auth";
import { checkPublishPreflight } from "@/lib/executor/git";
import { getExecutionTicketDetail } from "@/lib/executor/store";

export const dynamic = "force-dynamic";

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const forbidden = requireExecutorRole(req, "developer");
    if (forbidden) return forbidden;
    const { id } = await params;
    const detail = await getExecutionTicketDetail(id);
    if (!detail) return NextResponse.json({ error: "Execution ticket not found" }, { status: 404 });
    const cwd = detail.ticket.repo.localPath;
    if (!cwd?.trim()) return NextResponse.json({ error: "Local repository path is required for publish preflight." }, { status: 400 });
    return NextResponse.json({ preflight: await checkPublishPreflight(detail.ticket, cwd) });
  } catch (error) {
    const status = typeof (error as { status?: unknown }).status === "number" ? (error as { status: number }).status : 500;
    return NextResponse.json(errorResponse(error), { status });
  }
}

function errorResponse(error: unknown) {
  return { error: error instanceof Error ? error.message : String(error) };
}

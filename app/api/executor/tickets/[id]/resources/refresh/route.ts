import { NextResponse } from "next/server";
import { fetchExecutionResources } from "@/lib/executor/resources";
import { getExecutionTicketDetail } from "@/lib/executor/store";

export const dynamic = "force-dynamic";

export async function POST(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const detail = await getExecutionTicketDetail(id);
    if (!detail) return NextResponse.json({ error: "Execution ticket not found" }, { status: 404 });
    return NextResponse.json({ resources: await fetchExecutionResources(detail.ticket.resourceRefs) });
  } catch (error) {
    const status = typeof (error as { status?: unknown }).status === "number" ? (error as { status: number }).status : 500;
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status });
  }
}

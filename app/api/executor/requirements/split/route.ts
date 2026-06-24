import { NextResponse } from "next/server";
import { suggestExecutionTickets } from "@/lib/executor/analytics";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    const body = await req.json().catch(() => ({})) as { title?: string; description?: string; acceptanceCriteria?: string };
    if (!body.title?.trim()) return NextResponse.json({ error: "title is required" }, { status: 400 });
    if (!body.description?.trim()) return NextResponse.json({ error: "description is required" }, { status: 400 });
    return NextResponse.json({ suggestedTickets: suggestExecutionTickets({ title: body.title, description: body.description, acceptanceCriteria: body.acceptanceCriteria }) });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 });
  }
}

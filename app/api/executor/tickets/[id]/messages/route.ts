import { NextResponse } from "next/server";
import { requireExecutorRole } from "@/lib/executor/auth";
import { addExecutionMessage } from "@/lib/executor/store";

export const dynamic = "force-dynamic";

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const forbidden = requireExecutorRole(req, "developer");
    if (forbidden) return forbidden;
    const { id } = await params;
    const body = await req.json().catch(() => ({})) as { content?: string; authorName?: string };
    if (!body.content?.trim()) return NextResponse.json({ error: "content is required" }, { status: 400 });
    const message = await addExecutionMessage({
      ticketId: id,
      authorType: "human",
      authorName: body.authorName,
      content: body.content,
    });
    return NextResponse.json({ message });
  } catch (error) {
    const status = typeof (error as { status?: unknown }).status === "number" ? (error as { status: number }).status : 500;
    return NextResponse.json(errorResponse(error), { status });
  }
}

function errorResponse(error: unknown) {
  return { error: error instanceof Error ? error.message : String(error) };
}

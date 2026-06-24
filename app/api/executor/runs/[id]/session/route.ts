import { NextResponse } from "next/server";
import { buildSessionContext, getLeafId, getSessionEntries, resolveSessionPath } from "@/lib/session-reader";
import { getExecutionRun } from "@/lib/executor/store";

export const dynamic = "force-dynamic";

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const run = await getExecutionRun(id);
    if (!run) return NextResponse.json({ error: "Execution run not found" }, { status: 404 });
    if (!run.sessionId) return NextResponse.json({ messages: [], entryIds: [], sessionId: null });

    const sessionPath = await resolveSessionPath(run.sessionId);
    if (!sessionPath) return NextResponse.json({ error: "Linked Pi session not found" }, { status: 404 });

    const entries = await getSessionEntries(sessionPath);
    const context = await buildSessionContext(entries, getLeafId(entries));
    return NextResponse.json({
      sessionId: run.sessionId,
      sessionPath,
      messages: context.messages,
      entryIds: context.entryIds,
      model: context.model,
      thinkingLevel: context.thinkingLevel,
    });
  } catch (error) {
    const status = typeof (error as { status?: unknown }).status === "number" ? (error as { status: number }).status : 500;
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status });
  }
}

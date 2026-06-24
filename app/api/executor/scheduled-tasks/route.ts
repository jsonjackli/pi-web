import { NextResponse } from "next/server";
import { requireExecutorRole } from "@/lib/executor/auth";
import { listScheduledTasks, upsertScheduledTask } from "@/lib/executor/store";
import type { ExecutionScheduledTask } from "@/lib/executor/types";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return NextResponse.json({ tasks: await listScheduledTasks() });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 });
  }
}

export async function POST(req: Request) {
  try {
    const forbidden = requireExecutorRole(req, "maintainer");
    if (forbidden) return forbidden;
    const body = await req.json().catch(() => ({})) as Partial<ExecutionScheduledTask>;
    if (!body.name?.trim()) return NextResponse.json({ error: "name is required" }, { status: 400 });
    if (!body.kind) return NextResponse.json({ error: "kind is required" }, { status: 400 });
    if (!body.prompt?.trim()) return NextResponse.json({ error: "prompt is required" }, { status: 400 });
    return NextResponse.json({ task: await upsertScheduledTask(body as Partial<ExecutionScheduledTask> & Pick<ExecutionScheduledTask, "name" | "kind" | "prompt">) });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 });
  }
}

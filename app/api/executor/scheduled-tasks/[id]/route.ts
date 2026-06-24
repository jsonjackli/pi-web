import { NextResponse } from "next/server";
import { requireExecutorRole } from "@/lib/executor/auth";
import { deleteScheduledTask, upsertScheduledTask } from "@/lib/executor/store";
import type { ExecutionScheduledTask } from "@/lib/executor/types";

export const dynamic = "force-dynamic";

export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const forbidden = requireExecutorRole(req, "maintainer");
    if (forbidden) return forbidden;
    const { id } = await params;
    const body = await req.json().catch(() => ({})) as Partial<ExecutionScheduledTask>;
    if (!body.name?.trim()) return NextResponse.json({ error: "name is required" }, { status: 400 });
    if (!body.kind) return NextResponse.json({ error: "kind is required" }, { status: 400 });
    if (!body.prompt?.trim()) return NextResponse.json({ error: "prompt is required" }, { status: 400 });
    return NextResponse.json({ task: await upsertScheduledTask({ ...body, id } as Partial<ExecutionScheduledTask> & Pick<ExecutionScheduledTask, "name" | "kind" | "prompt">) });
  } catch (error) {
    const status = typeof (error as { status?: unknown }).status === "number" ? (error as { status: number }).status : 500;
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status });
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
    await deleteScheduledTask(id);
    return NextResponse.json({ ok: true });
  } catch (error) {
    const status = typeof (error as { status?: unknown }).status === "number" ? (error as { status: number }).status : 500;
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status });
  }
}

import { NextResponse } from "next/server";
import { deleteAgentProfile, upsertAgentProfile } from "@/lib/executor/store";
import type { AgentProfile } from "@/lib/executor/types";

export const dynamic = "force-dynamic";

export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const body = await req.json().catch(() => ({})) as Partial<AgentProfile>;
    if (!body.name?.trim()) return NextResponse.json({ error: "name is required" }, { status: 400 });
    if (!body.provider) return NextResponse.json({ error: "provider is required" }, { status: 400 });
    return NextResponse.json({ profile: await upsertAgentProfile({ ...body, id } as Partial<AgentProfile> & Pick<AgentProfile, "name" | "provider">) });
  } catch (error) {
    const status = typeof (error as { status?: unknown }).status === "number" ? (error as { status: number }).status : 500;
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status });
  }
}

export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    await deleteAgentProfile(id);
    return NextResponse.json({ ok: true });
  } catch (error) {
    const status = typeof (error as { status?: unknown }).status === "number" ? (error as { status: number }).status : 500;
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status });
  }
}

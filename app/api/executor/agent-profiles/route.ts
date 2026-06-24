import { NextResponse } from "next/server";
import { listAgentProfiles, upsertAgentProfile } from "@/lib/executor/store";
import type { AgentProfile } from "@/lib/executor/types";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return NextResponse.json({ profiles: await listAgentProfiles() });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 });
  }
}

export async function POST(req: Request) {
  try {
    const body = await req.json().catch(() => ({})) as Partial<AgentProfile>;
    if (!body.name?.trim()) return NextResponse.json({ error: "name is required" }, { status: 400 });
    if (!body.provider) return NextResponse.json({ error: "provider is required" }, { status: 400 });
    return NextResponse.json({ profile: await upsertAgentProfile(body as Partial<AgentProfile> & Pick<AgentProfile, "name" | "provider">) });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 });
  }
}

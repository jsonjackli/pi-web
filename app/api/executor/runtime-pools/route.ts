import { NextResponse } from "next/server";
import { listRuntimePools, upsertRuntimePool } from "@/lib/executor/store";
import type { RuntimePool } from "@/lib/executor/types";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return NextResponse.json({ pools: await listRuntimePools() });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 });
  }
}

export async function POST(req: Request) {
  try {
    const body = await req.json().catch(() => ({})) as Partial<RuntimePool>;
    if (!body.name?.trim()) return NextResponse.json({ error: "name is required" }, { status: 400 });
    return NextResponse.json({ pool: await upsertRuntimePool(body as Partial<RuntimePool> & Pick<RuntimePool, "name">) });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 });
  }
}

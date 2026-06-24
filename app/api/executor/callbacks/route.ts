import { NextResponse } from "next/server";
import { listRequirementCallbackEvents } from "@/lib/executor/store";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const limit = Number(url.searchParams.get("limit") ?? 100);
    return NextResponse.json({ callbacks: await listRequirementCallbackEvents(Number.isFinite(limit) ? limit : 100) });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 });
  }
}

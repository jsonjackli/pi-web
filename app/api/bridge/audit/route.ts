import { NextResponse } from "next/server";
import { getBridgePersistentStore } from "@/lib/bridge/persistent-store";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const limit = Number(searchParams.get("limit") ?? 200);
  return NextResponse.json({ audit: getBridgePersistentStore().readAudit(limit) });
}

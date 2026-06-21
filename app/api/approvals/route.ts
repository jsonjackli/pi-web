import { NextResponse } from "next/server";
import { getBridgeBroker } from "@/lib/bridge/broker-provider";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const status = searchParams.get("status") as "pending" | "approved" | "denied" | null;
  const approvals = getBridgeBroker().approvals.list(status ?? undefined);
  return NextResponse.json({ approvals });
}

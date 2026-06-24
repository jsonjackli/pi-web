import { NextResponse } from "next/server";
import { listExecutionApprovals } from "@/lib/executor/store";
import type { ExecutionApproval } from "@/lib/executor/types";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    const status = new URL(req.url).searchParams.get("status") as ExecutionApproval["status"] | null;
    return NextResponse.json({ approvals: await listExecutionApprovals(status ?? undefined) });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 });
  }
}

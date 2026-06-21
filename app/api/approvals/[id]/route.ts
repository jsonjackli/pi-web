import { NextResponse } from "next/server";
import { getBridgeBroker } from "@/lib/bridge/broker-provider";

export const dynamic = "force-dynamic";

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const body = await req.json().catch(() => ({})) as { approved?: boolean };
    await getBridgeBroker().sendApprovalResponse(id, Boolean(body.approved));
    return NextResponse.json({ ok: true });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 400 });
  }
}

import { NextResponse } from "next/server";
import { getBridgeBroker } from "@/lib/bridge/broker-provider";
import { getBridgeWorkerAuthStore } from "@/lib/bridge/worker-auth";

export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  getBridgeWorkerAuthStore().revokeWorker(id);
  getBridgeBroker().unregisterWorker(id);
  return NextResponse.json({ ok: true });
}


import { NextResponse } from "next/server";
import { getBridgeBroker } from "@/lib/bridge/broker-provider";
import { getPollingTransport } from "@/lib/bridge/polling-server";
import type { BridgeMessage } from "@/lib/bridge/protocol";

export const dynamic = "force-dynamic";

interface WorkerMessageRequest {
  workerId?: string;
  token?: string;
  message?: BridgeMessage;
}

export async function POST(req: Request) {
  try {
    const body = await req.json().catch(() => ({})) as WorkerMessageRequest;
    if (!body.workerId || !body.token || !body.message) {
      return NextResponse.json({ error: "workerId, token, and message are required" }, { status: 400 });
    }

    getPollingTransport(body.workerId, body.token);
    getBridgeBroker().receiveMessage(body.message);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 400 });
  }
}

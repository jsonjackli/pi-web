import { NextResponse } from "next/server";
import { unregisterPollingWorker } from "@/lib/bridge/polling-server";

export const dynamic = "force-dynamic";

interface DisconnectRequest {
  workerId?: string;
  token?: string;
}

export async function POST(req: Request) {
  try {
    const body = await req.json().catch(() => ({})) as DisconnectRequest;
    if (!body.workerId) {
      return NextResponse.json({ error: "workerId is required" }, { status: 400 });
    }

    unregisterPollingWorker(body.workerId, body.token);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 400 });
  }
}

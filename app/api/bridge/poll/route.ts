import { NextResponse } from "next/server";
import { getPollingTransport } from "@/lib/bridge/polling-server";

export const dynamic = "force-dynamic";

interface PollRequest {
  workerId?: string;
  token?: string;
  timeoutMs?: number;
}

export async function POST(req: Request) {
  try {
    const body = await req.json().catch(() => ({})) as PollRequest;
    if (!body.workerId || !body.token) {
      return NextResponse.json({ error: "workerId and token are required" }, { status: 400 });
    }

    const timeoutMs = Math.max(0, Math.min(Number(body.timeoutMs ?? 25_000), 30_000));
    const messages = await getPollingTransport(body.workerId, body.token).poll(timeoutMs);
    return NextResponse.json({ messages });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 401 });
  }
}

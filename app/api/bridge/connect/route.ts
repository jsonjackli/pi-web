import { NextResponse } from "next/server";
import { registerPollingWorker } from "@/lib/bridge/polling-server";
import type { WorkerHelloMessage } from "@/lib/bridge/protocol";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    const hello = await req.json() as WorkerHelloMessage;
    if (hello.type !== "worker_hello") {
      return NextResponse.json({ error: "Expected worker_hello" }, { status: 400 });
    }

    const { workerId, transport } = registerPollingWorker(hello);
    const messages = await transport.poll(0);
    return NextResponse.json({ workerId, messages });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 401 });
  }
}

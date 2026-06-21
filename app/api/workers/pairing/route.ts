import { NextResponse } from "next/server";
import { getBridgeWorkerAuthStore } from "@/lib/bridge/worker-auth";

export async function POST(req: Request) {
  try {
    const body = await req.json().catch(() => ({})) as { ttlMs?: number; serverUrl?: string };
    const pairing = getBridgeWorkerAuthStore().createPairingToken(body.ttlMs);
    const serverUrl = body.serverUrl ?? process.env.PI_WORKER_PUBLIC_BRIDGE_URL ?? new URL(req.url).origin;
    const command = serverUrl
      ? `pi-worker --server ${serverUrl} --token ${pairing.token}`
      : `pi-worker --server <bridge-url> --token ${pairing.token}`;
    return NextResponse.json({ ...pairing, command });
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}

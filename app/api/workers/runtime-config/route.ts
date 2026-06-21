import { randomUUID } from "crypto";
import { NextResponse } from "next/server";
import { getBridgeWorkerAuthStore } from "@/lib/bridge/worker-auth";
import { RuntimeWorkerConfig, saveRuntimeConfig } from "@/lib/bridge/runtime-config-store";

export async function POST(req: Request) {
  try {
    const body = await req.json().catch(() => ({})) as {
      serverUrl?: string;
      ttlMs?: number;
    };
    const serverUrl = normalizeServerUrl(body.serverUrl ?? process.env.PI_WORKER_PUBLIC_BRIDGE_URL ?? new URL(req.url).origin);
    const pairing = getBridgeWorkerAuthStore().createPairingToken(body.ttlMs);
    const id = randomUUID();
    const config: RuntimeWorkerConfig = {
      id,
      serverUrl,
      token: pairing.token,
      expiresAt: pairing.expiresAt,
    };
    saveRuntimeConfig(config);
    const setupUrl = new URL(`/api/workers/runtime-config/${id}`, serverUrl).toString();
    return NextResponse.json({ ...config, setupUrl });
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}

function normalizeServerUrl(value: string): string {
  const url = new URL(value);
  url.pathname = "";
  url.search = "";
  url.hash = "";
  return url.toString().replace(/\/$/, "");
}

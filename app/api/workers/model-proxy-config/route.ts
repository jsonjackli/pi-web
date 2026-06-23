import { NextRequest } from "next/server";
import { getBridgeWorkerAuthStore } from "@/lib/bridge/worker-auth";
import { buildWorkerProxyModelsConfig } from "@/lib/models-config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest): Promise<Response> {
  const token = parseBearerToken(request);
  if (!token || !getBridgeWorkerAuthStore().validateWorkerSecret(token)) {
    return Response.json({ error: "Unauthorized worker proxy token" }, { status: 401 });
  }

  const url = new URL(request.url);
  const serverUrl = `${url.protocol}//${url.host}`;
  return Response.json(buildWorkerProxyModelsConfig(serverUrl));
}

function parseBearerToken(request: NextRequest): string | undefined {
  const auth = request.headers.get("authorization") ?? "";
  return auth.match(/^Bearer\s+(.+)$/i)?.[1]?.trim();
}

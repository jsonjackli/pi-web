import { NextRequest } from "next/server";
import { getBridgeWorkerAuthStore } from "@/lib/bridge/worker-auth";
import { getProviderConfig } from "@/lib/models-config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ provider: string; path?: string[] }> };

export async function GET(request: NextRequest, context: RouteContext): Promise<Response> {
  return proxy(request, context);
}

export async function POST(request: NextRequest, context: RouteContext): Promise<Response> {
  return proxy(request, context);
}

export async function PUT(request: NextRequest, context: RouteContext): Promise<Response> {
  return proxy(request, context);
}

export async function DELETE(request: NextRequest, context: RouteContext): Promise<Response> {
  return proxy(request, context);
}

async function proxy(request: NextRequest, context: RouteContext): Promise<Response> {
  const workerToken = parseBearerToken(request);
  if (!workerToken || !getBridgeWorkerAuthStore().validateWorkerSecret(workerToken)) {
    return Response.json({ error: "Unauthorized worker proxy token" }, { status: 401 });
  }

  const { provider: providerName, path = [] } = await context.params;
  const provider = getProviderConfig(providerName);
  if (!provider) {
    return Response.json({ error: `Unknown model provider: ${providerName}` }, { status: 404 });
  }
  if (!provider.baseUrl || !provider.apiKey) {
    return Response.json({ error: `Provider is missing baseUrl or apiKey: ${providerName}` }, { status: 503 });
  }

  const url = new URL(request.url);
  const upstreamUrl = `${provider.baseUrl.replace(/\/+$/, "")}/${path.map(encodeURIComponent).join("/")}${url.search}`;
  const headers = new Headers(request.headers);
  headers.delete("host");
  headers.delete("content-length");
  headers.set("authorization", `Bearer ${provider.apiKey}`);

  for (const [key, value] of Object.entries(provider.headers ?? {})) {
    headers.set(key, value);
  }

  const init: RequestInit = {
    method: request.method,
    headers,
    body: request.method === "GET" || request.method === "HEAD" ? undefined : request.body ?? undefined,
    duplex: "half",
  } as RequestInit;

  const response = await fetch(upstreamUrl, init);
  const responseHeaders = new Headers(response.headers);
  responseHeaders.delete("content-encoding");
  responseHeaders.delete("content-length");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers: responseHeaders,
  });
}

function parseBearerToken(request: NextRequest): string | undefined {
  const auth = request.headers.get("authorization") ?? "";
  return auth.match(/^Bearer\s+(.+)$/i)?.[1]?.trim();
}

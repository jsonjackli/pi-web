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
  try {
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
    const headers = buildUpstreamHeaders(request, provider.apiKey, provider.headers);

    const init: RequestInit = {
      method: request.method,
      headers,
      body: request.method === "GET" || request.method === "HEAD" ? undefined : await request.arrayBuffer(),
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
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[llm-proxy] provider proxy failed: ${message}`);
    return Response.json({ error: `LLM provider proxy failed: ${message}` }, { status: 502 });
  }
}

function parseBearerToken(request: NextRequest): string | undefined {
  const auth = request.headers.get("authorization") ?? "";
  return auth.match(/^Bearer\s+(.+)$/i)?.[1]?.trim();
}

function buildUpstreamHeaders(
  request: NextRequest,
  apiKey: string,
  extraHeaders: Record<string, string> | undefined,
): Headers {
  const headers = new Headers();
  const contentType = request.headers.get("content-type");
  const accept = request.headers.get("accept");
  const userAgent = request.headers.get("user-agent");
  if (contentType) headers.set("content-type", contentType);
  if (accept) headers.set("accept", accept);
  if (userAgent) headers.set("user-agent", userAgent);
  headers.set("authorization", `Bearer ${apiKey}`);

  for (const [key, value] of Object.entries(extraHeaders ?? {})) {
    headers.set(key, value);
  }
  return headers;
}

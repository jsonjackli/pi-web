import { NextRequest } from "next/server";
import { getBridgeWorkerAuthStore } from "../../../../../lib/bridge/worker-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ path?: string[] }> };

export async function GET(request: NextRequest, context: RouteContext): Promise<Response> {
  return proxy(request, context);
}

export async function POST(request: NextRequest, context: RouteContext): Promise<Response> {
  return proxy(request, context);
}

async function proxy(request: NextRequest, context: RouteContext): Promise<Response> {
  const auth = request.headers.get("authorization") ?? "";
  const token = auth.match(/^Bearer\s+(.+)$/i)?.[1]?.trim();
  if (!token || !getBridgeWorkerAuthStore().validateWorkerSecret(token)) {
    return Response.json({ error: "Unauthorized worker proxy token" }, { status: 401 });
  }

  const baseUrl = process.env.PI_LLM_PROXY_BASE_URL?.replace(/\/+$/, "");
  const apiKey = process.env.PI_LLM_PROXY_API_KEY;
  if (!baseUrl || !apiKey) {
    return Response.json({ error: "LLM proxy is not configured" }, { status: 503 });
  }

  const { path = [] } = await context.params;
  const url = new URL(request.url);
  const upstreamUrl = `${baseUrl}/${path.map(encodeURIComponent).join("/")}${url.search}`;
  const headers = new Headers(request.headers);
  headers.set("authorization", `Bearer ${apiKey}`);
  headers.delete("host");
  headers.delete("content-length");

  const init: RequestInit = {
    method: request.method,
    headers,
    body: request.method === "GET" || request.method === "HEAD" ? undefined : await rewriteBody(request),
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

async function rewriteBody(request: NextRequest): Promise<BodyInit | undefined> {
  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.includes("application/json")) return request.body ?? undefined;

  const raw = await request.text();
  if (!raw) return undefined;
  const enforcedModel = process.env.PI_COMPANY_MODEL_ID?.trim();
  if (!enforcedModel || process.env.PI_COMPANY_MODEL_ENFORCED !== "true") return raw;

  try {
    const json = JSON.parse(raw) as Record<string, unknown>;
    json.model = enforcedModel;
    return JSON.stringify(json);
  } catch {
    return raw;
  }
}

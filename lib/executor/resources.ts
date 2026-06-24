import { existsSync, readFileSync, statSync } from "fs";
import { fileURLToPath } from "url";
import { redactSecrets } from "./redaction";
import type { ExecutionFetchedResource, ExecutionResourceRef } from "./types";

const MAX_RESOURCE_BYTES = 96 * 1024;
const FETCH_TIMEOUT_MS = 8_000;
const TEXT_EXTENSIONS = new Set([
  ".txt",
  ".md",
  ".mdx",
  ".json",
  ".yaml",
  ".yml",
  ".csv",
  ".tsv",
  ".html",
  ".htm",
  ".xml",
]);

export async function fetchExecutionResources(resourceRefs: ExecutionResourceRef[]): Promise<ExecutionFetchedResource[]> {
  const resources = await Promise.all(resourceRefs.map((resource) => fetchExecutionResource(resource)));
  return resources;
}

async function fetchExecutionResource(resource: ExecutionResourceRef): Promise<ExecutionFetchedResource> {
  const base = {
    refId: resource.id,
    type: resource.type,
    title: resource.title,
    url: resource.url,
    fetchedAt: new Date().toISOString(),
  };

  if (!resource.url?.trim()) {
    return { ...base, status: "skipped", error: "No resource URL provided." };
  }

  try {
    if (resource.url.startsWith("http://") || resource.url.startsWith("https://")) {
      return await fetchHttpResource(resource, base);
    }
    return fetchLocalResource(resource, base);
  } catch (error) {
    return {
      ...base,
      status: "failed",
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

async function fetchHttpResource(
  resource: ExecutionResourceRef,
  base: Omit<ExecutionFetchedResource, "status">
): Promise<ExecutionFetchedResource> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const response = await fetch(resource.url!, {
      signal: controller.signal,
      headers: {
        accept: "text/*, application/json, application/xml;q=0.9, */*;q=0.1",
        ...authHeadersForResource(resource.url!),
      },
    });
    const contentType = response.headers.get("content-type") ?? undefined;
    if (!response.ok) {
      return { ...base, status: "failed", contentType, error: `HTTP ${response.status}` };
    }
    const raw = await response.text();
    const { content, truncated } = boundText(raw, MAX_RESOURCE_BYTES);
    return { ...base, status: "fetched", contentType, content, truncated };
  } finally {
    clearTimeout(timeout);
  }
}

function authHeadersForResource(url: string): Record<string, string> {
  const config = process.env.PI_EXECUTOR_RESOURCE_AUTH_JSON;
  if (!config?.trim()) return {};
  try {
    const parsed = JSON.parse(config) as Record<string, Record<string, string> | string | undefined>;
    const parsedUrl = new URL(url);
    const credentials = parsed[parsedUrl.origin] ?? parsed[parsedUrl.hostname];
    if (!credentials) return {};
    if (typeof credentials === "string") return { authorization: `Bearer ${credentials}` };
    return Object.fromEntries(
      Object.entries(credentials)
        .filter(([, value]) => typeof value === "string" && value.trim())
        .map(([key, value]) => [key.toLowerCase(), value.trim()])
    );
  } catch {
    return {};
  }
}

function fetchLocalResource(
  resource: ExecutionResourceRef,
  base: Omit<ExecutionFetchedResource, "status">
): ExecutionFetchedResource {
  const path = resource.url!.startsWith("file://") ? fileURLToPath(resource.url!) : resource.url!;
  if (!existsSync(path)) return { ...base, status: "failed", error: `Local resource does not exist: ${path}` };
  const stats = statSync(path);
  if (!stats.isFile()) return { ...base, status: "skipped", error: `Local resource is not a file: ${path}` };
  const ext = path.slice(path.lastIndexOf(".")).toLowerCase();
  if (!TEXT_EXTENSIONS.has(ext)) return { ...base, status: "skipped", error: `Unsupported local resource type: ${ext || "unknown"}` };
  const raw = readFileSync(path, "utf8");
  const { content, truncated } = boundText(raw, MAX_RESOURCE_BYTES);
  return { ...base, status: "fetched", contentType: `text/${ext.slice(1) || "plain"}`, content, truncated };
}

function boundText(value: string, maxBytes: number): { content: string; truncated: boolean } {
  const redacted = redactSecrets(value);
  const buffer = Buffer.from(redacted, "utf8");
  if (buffer.byteLength <= maxBytes) return { content: redacted, truncated: false };
  return { content: buffer.subarray(0, maxBytes).toString("utf8"), truncated: true };
}

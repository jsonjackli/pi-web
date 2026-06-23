import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs";
import { dirname, join } from "path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

export interface ModelEntry {
  id: string;
  name?: string;
  [key: string]: unknown;
}

export interface ProviderEntry {
  api?: string;
  baseUrl?: string;
  apiKey?: string;
  headers?: Record<string, string>;
  compat?: Record<string, unknown>;
  modelOverrides?: Record<string, unknown>;
  models?: ModelEntry[];
  [key: string]: unknown;
}

export interface ModelsJson {
  providers?: Record<string, ProviderEntry>;
  [key: string]: unknown;
}

export interface WorkerProxyProviderConfig {
  api?: string;
  proxyBaseUrl: string;
  compat?: Record<string, unknown>;
  modelOverrides?: Record<string, unknown>;
  models?: ModelEntry[];
}

export interface WorkerProxyModelsConfig {
  providers: Record<string, WorkerProxyProviderConfig>;
}

export function getModelsPath(): string {
  return join(getAgentDir(), "models.json");
}

export function readModelsJson(): ModelsJson {
  const path = getModelsPath();
  if (!existsSync(path)) return { providers: {} };
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as ModelsJson;
    if (!parsed.providers || typeof parsed.providers !== "object") parsed.providers = {};
    return parsed;
  } catch {
    return { providers: {} };
  }
}

export function writeModelsJson(data: ModelsJson): void {
  const path = getModelsPath();
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(data, null, 2), "utf8");
}

export function getProviderConfig(providerName: string): ProviderEntry | null {
  const providers = readModelsJson().providers ?? {};
  const provider = providers[providerName];
  return provider && typeof provider === "object" ? provider : null;
}

export function buildWorkerProxyModelsConfig(serverUrl: string): WorkerProxyModelsConfig {
  const normalizedServerUrl = serverUrl.replace(/\/+$/, "");
  const providers = readModelsJson().providers ?? {};
  const safeProviders: WorkerProxyModelsConfig["providers"] = {};

  for (const [providerName, provider] of Object.entries(providers)) {
    if (!provider || typeof provider !== "object") continue;
    if (!provider.baseUrl || !provider.apiKey) continue;
    safeProviders[providerName] = {
      api: provider.api ?? "openai-completions",
      proxyBaseUrl: `${normalizedServerUrl}/api/llm-proxy/providers/${encodeURIComponent(providerName)}/v1`,
      compat: provider.compat,
      modelOverrides: provider.modelOverrides,
      models: provider.models,
    };
  }

  return { providers: safeProviders };
}

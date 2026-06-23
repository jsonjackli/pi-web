import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs";
import { homedir } from "os";
import { dirname, join } from "path";

const MANAGED_MARKER = "piWebManagedProxy";

interface ModelEntry {
  id: string;
  name?: string;
  [key: string]: unknown;
}

interface ProviderEntry {
  api?: string;
  baseUrl?: string;
  apiKey?: string;
  compat?: Record<string, unknown>;
  modelOverrides?: Record<string, unknown>;
  models?: ModelEntry[];
  [key: string]: unknown;
}

interface ModelsJson {
  providers?: Record<string, ProviderEntry>;
  [key: string]: unknown;
}

interface WorkerProxyProviderConfig {
  api?: string;
  proxyBaseUrl: string;
  compat?: Record<string, unknown>;
  modelOverrides?: Record<string, unknown>;
  models?: ModelEntry[];
}

interface WorkerProxyModelsConfig {
  providers?: Record<string, WorkerProxyProviderConfig>;
}

export interface SyncManagedModelProxyResult {
  ok: true;
  modelsPath: string;
  managedProviders: string[];
  removedProviders: string[];
}

export async function installCompanyModelProxy(serverUrl: string, workerSecret: string): Promise<void> {
  await syncManagedModelProxyConfig(serverUrl, workerSecret);
}

export async function syncManagedModelProxyConfig(serverUrl: string, workerSecret: string): Promise<SyncManagedModelProxyResult> {
  if (process.env.PI_WORKER_INSTALL_COMPANY_MODEL_PROXY === "false") {
    return { ok: true, modelsPath: getModelsPath(), managedProviders: [], removedProviders: [] };
  }

  const normalizedServerUrl = serverUrl.replace(/\/+$/, "");
  const response = await fetch(`${normalizedServerUrl}/api/workers/model-proxy-config`, {
    headers: { authorization: `Bearer ${workerSecret}` },
  });
  if (!response.ok) {
    throw new Error(`Failed to sync worker model config: HTTP ${response.status}`);
  }

  const remote = await response.json().catch(() => ({})) as WorkerProxyModelsConfig;
  const nextProviders = remote.providers ?? {};
  const modelsPath = getModelsPath();
  const current = readModelsJson(modelsPath);
  current.providers ??= {};

  const removedProviders: string[] = [];
  for (const [providerName, provider] of Object.entries(current.providers)) {
    if (provider?.compat?.[MANAGED_MARKER] === true && !nextProviders[providerName]) {
      delete current.providers[providerName];
      removedProviders.push(providerName);
    }
  }

  for (const [providerName, provider] of Object.entries(nextProviders)) {
    current.providers[providerName] = {
      api: provider.api ?? "openai-completions",
      baseUrl: provider.proxyBaseUrl,
      apiKey: workerSecret,
      compat: {
        ...(provider.compat ?? {}),
        [MANAGED_MARKER]: true,
      },
      modelOverrides: provider.modelOverrides,
      models: provider.models ?? [],
    };
  }

  mkdirSync(dirname(modelsPath), { recursive: true });
  writeFileSync(modelsPath, `${JSON.stringify(current, null, 2)}\n`, "utf8");

  return {
    ok: true,
    modelsPath,
    managedProviders: Object.keys(nextProviders),
    removedProviders,
  };
}

function getModelsPath(): string {
  if (process.env.PI_WORKER_MODELS_JSON_PATH) return expandHome(process.env.PI_WORKER_MODELS_JSON_PATH);
  return join(getAgentDir(), "models.json");
}

function getAgentDir(): string {
  return expandHome(process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent"));
}

function expandHome(value: string): string {
  if (value === "~") return homedir();
  if (value.startsWith("~/")) return join(homedir(), value.slice(2));
  return value;
}

function readModelsJson(path: string): ModelsJson {
  if (!existsSync(path)) return { providers: {} };
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as ModelsJson;
    if (!parsed.providers || typeof parsed.providers !== "object") parsed.providers = {};
    return parsed;
  } catch {
    return { providers: {} };
  }
}

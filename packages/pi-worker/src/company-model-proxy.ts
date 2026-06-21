import { mkdirSync, readFileSync, writeFileSync } from "fs";
import { homedir } from "os";
import { dirname, join } from "path";

interface ModelRef {
  provider: string;
  modelId: string;
}

interface ModelsResponse {
  defaultModel?: ModelRef | null;
  modelPolicy?: {
    enforced?: boolean;
    defaultModel?: ModelRef | null;
  };
}

interface ModelsJson {
  providers?: Record<string, {
    api?: string;
    baseUrl?: string;
    apiKey?: string;
    models?: Array<{ id: string; name?: string }>;
  }>;
}

export async function installCompanyModelProxy(serverUrl: string, workerSecret: string): Promise<void> {
  if (process.env.PI_WORKER_INSTALL_COMPANY_MODEL_PROXY === "false") return;

  const normalizedServerUrl = serverUrl.replace(/\/+$/, "");
  const response = await fetch(`${normalizedServerUrl}/api/models`);
  if (!response.ok) return;

  const models = await response.json().catch(() => null) as ModelsResponse | null;
  const companyModel = models?.modelPolicy?.defaultModel ?? models?.defaultModel;
  if (!companyModel?.provider || !companyModel.modelId) return;

  const modelsPath = process.env.PI_WORKER_MODELS_JSON_PATH ?? join(homedir(), ".pi", "agent", "models.json");
  const current = readModelsJson(modelsPath);
  current.providers ??= {};
  current.providers[companyModel.provider] = {
    api: "openai-completions",
    baseUrl: `${normalizedServerUrl}/api/llm-proxy/v1`,
    apiKey: workerSecret,
    models: [
      {
        id: companyModel.modelId,
        name: `Company managed ${companyModel.modelId}`,
      },
    ],
  };

  mkdirSync(dirname(modelsPath), { recursive: true });
  writeFileSync(modelsPath, `${JSON.stringify(current, null, 2)}\n`, "utf8");
}

function readModelsJson(path: string): ModelsJson {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as ModelsJson;
  } catch {
    return { providers: {} };
  }
}

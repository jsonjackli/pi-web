export interface RuntimeWorkerConfig {
  id: string;
  serverUrl: string;
  token: string;
  expiresAt: number;
}

declare global {
  var __piRuntimeWorkerConfigs: Map<string, RuntimeWorkerConfig> | undefined;
}

function getRuntimeConfigs(): Map<string, RuntimeWorkerConfig> {
  if (!globalThis.__piRuntimeWorkerConfigs) {
    globalThis.__piRuntimeWorkerConfigs = new Map();
  }
  return globalThis.__piRuntimeWorkerConfigs;
}

export function saveRuntimeConfig(config: RuntimeWorkerConfig): RuntimeWorkerConfig {
  getRuntimeConfigs().set(config.id, config);
  return config;
}

export function readRuntimeConfig(id: string): RuntimeWorkerConfig | null {
  const store = getRuntimeConfigs();
  const config = store.get(id);
  if (!config) return null;
  if (Date.now() > config.expiresAt) {
    store.delete(id);
    return null;
  }
  return config;
}

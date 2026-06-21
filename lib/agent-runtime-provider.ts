import type { AgentRuntime } from "./agent-runtime";
import { HybridAgentRuntime } from "./hybrid-agent-runtime";
import { LocalAgentRuntime } from "./local-agent-runtime";
import { RemoteWorkerRuntime } from "./remote-worker-runtime";

declare global {
  var __piAgentRuntime: AgentRuntime | undefined;
}

export type AgentRuntimeMode = "local" | "remote" | "hybrid";

function getRuntimeMode(): AgentRuntimeMode {
  const mode = process.env.PI_RUNTIME_MODE;
  if (mode === "remote" || mode === "hybrid") return mode;
  return "local";
}

export function getAgentRuntime(): AgentRuntime {
  if (!globalThis.__piAgentRuntime) {
    const mode = getRuntimeMode();
    switch (mode) {
      case "local":
        globalThis.__piAgentRuntime = new LocalAgentRuntime();
        break;
      case "remote":
        globalThis.__piAgentRuntime = new RemoteWorkerRuntime();
        break;
      case "hybrid":
        globalThis.__piAgentRuntime = new HybridAgentRuntime();
        break;
    }
  }
  return globalThis.__piAgentRuntime;
}

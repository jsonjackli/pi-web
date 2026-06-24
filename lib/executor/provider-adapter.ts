import type { RuntimeAgentEvent } from "@/lib/agent-runtime";
import type { AgentProvider, ContextSnapshot, ExecutionRun, ExecutionTicket } from "./types";

export interface ExecutionProviderStartInput {
  ticket: ExecutionTicket;
  run: ExecutionRun;
  snapshot: ContextSnapshot;
  cwd: string;
  model?: { provider: string; modelId: string };
  toolNames?: string[];
  workerId?: string;
  workspaceId?: string;
  onEvent(event: RuntimeAgentEvent): void;
}

export interface ExecutionProviderStartResult {
  sessionId?: string;
  externalRunId?: string;
  result?: unknown;
}

export interface ExecutionProviderAbortInput {
  run: ExecutionRun;
  sessionId?: string;
  externalRunId?: string;
}

export interface ExecutionProviderState {
  running: boolean;
  state?: unknown;
}

export interface ExecutionProviderAdapter {
  provider: AgentProvider;
  start(input: ExecutionProviderStartInput): Promise<ExecutionProviderStartResult>;
  abort(input: ExecutionProviderAbortInput): Promise<void>;
  getState?(input: ExecutionProviderAbortInput): Promise<ExecutionProviderState>;
}

export class ProviderNotReadyError extends Error {
  constructor(provider: AgentProvider) {
    super(`Provider ${provider} is planned but not implemented yet.`);
    this.name = "ProviderNotReadyError";
  }
}

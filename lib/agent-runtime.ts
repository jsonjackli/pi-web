import type { SessionContext, SessionInfo, SessionTreeNode } from "./types";

export interface RuntimeAgentEvent {
  type: string;
  [key: string]: unknown;
}

export interface RuntimeSessionData {
  sessionId: string;
  filePath: string;
  info: SessionInfo | null;
  tree: SessionTreeNode[];
  leafId: string | null;
  context: SessionContext;
  agentState?: { running: boolean; state?: unknown };
}

export interface RuntimeSessionHandle {
  readonly sessionId: string;
  readonly sessionFile: string;
  isAlive(): boolean;
  send(command: Record<string, unknown>): Promise<unknown>;
  onEvent(listener: (event: RuntimeAgentEvent) => void): () => void;
  destroy(): void;
}

export interface StartSessionInput {
  sessionId: string;
  sessionFile: string;
  cwd: string;
  workerId?: string;
  workspaceId?: string;
  model?: { provider: string; modelId: string };
  toolNames?: string[];
}

export interface StartSessionResult {
  session: RuntimeSessionHandle;
  realSessionId: string;
}

export interface AgentRuntime {
  getSession(sessionId: string): RuntimeSessionHandle | undefined;
  startSession(input: StartSessionInput): Promise<StartSessionResult>;
  ensureSession(sessionId: string): Promise<RuntimeSessionHandle | null>;
  sendCommand(sessionId: string, command: Record<string, unknown>): Promise<unknown>;
  getState(sessionId: string): Promise<{ running: boolean; state?: unknown }>;
  subscribe(sessionId: string, listener: (event: RuntimeAgentEvent) => void): Promise<(() => void) | null>;
  listSessions(): Promise<SessionInfo[]>;
  getSessionData(sessionId: string, options?: { includeState?: boolean }): Promise<RuntimeSessionData | null>;
  getSessionContext(sessionId: string, leafId?: string | null): Promise<{ context: SessionContext } | null>;
  renameSession(sessionId: string, name: string): Promise<void>;
  deleteSession(sessionId: string): Promise<void>;
  destroySession(sessionId: string): void;
}

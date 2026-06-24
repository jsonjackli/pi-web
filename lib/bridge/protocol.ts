export const BRIDGE_PROTOCOL_VERSION = 1;

export interface WorkerWorkspace {
  workspaceId: string;
  name?: string;
  cwd: string;
  enabled?: boolean;
}

export type WorkerAgentType = "pi" | "codex" | "claude" | "gemini" | "generic-cli";

export interface WorkerAgentCapability {
  type: WorkerAgentType;
  available: boolean;
  label?: string;
  configured?: boolean;
  reason?: string;
}

export interface WorkerCapabilities {
  agents: WorkerAgentCapability[];
}

export type BridgeRequestName =
  | "start_session"
  | "send_command"
  | "get_state"
  | "list_sessions"
  | "get_session"
  | "get_context"
  | "list_files"
  | "read_file"
  | "file_meta"
  | "run_cli"
  | "delete_session"
  | "rename_session"
  | "sync_models_config";

export interface BridgeEnvelopeBase {
  protocolVersion: number;
}

export interface WorkerHelloMessage extends BridgeEnvelopeBase {
  type: "worker_hello";
  workerId?: string;
  workerName?: string;
  token: string;
  platform: string;
  cwd?: string;
  workspaces?: WorkerWorkspace[];
  capabilities?: WorkerCapabilities;
  defaultAgent?: WorkerAgentType;
  version?: string;
}

export interface WorkerReadyMessage extends BridgeEnvelopeBase {
  type: "worker_ready";
  workerId: string;
  workerSecret?: string;
}

export interface WorkerHeartbeatMessage extends BridgeEnvelopeBase {
  type: "worker_heartbeat";
  workerId: string;
  activeSessionIds?: string[];
  workspaces?: WorkerWorkspace[];
  capabilities?: WorkerCapabilities;
  defaultAgent?: WorkerAgentType;
}

export interface BridgeCommandRequest extends BridgeEnvelopeBase {
  type: "command_request";
  requestId: string;
  workerId: string;
  sessionId?: string;
  name: BridgeRequestName;
  payload?: Record<string, unknown>;
}

export interface BridgeCommandResponse extends BridgeEnvelopeBase {
  type: "command_response";
  requestId: string;
  ok: boolean;
  data?: unknown;
  error?: string;
}

export interface BridgeAgentEvent extends BridgeEnvelopeBase {
  type: "agent_event";
  workerId: string;
  sessionId: string;
  event: {
    type: string;
    [key: string]: unknown;
  };
}

export interface BridgeErrorMessage extends BridgeEnvelopeBase {
  type: "bridge_error";
  requestId?: string;
  code: string;
  message: string;
}

export interface BridgeApprovalRequest extends BridgeEnvelopeBase {
  type: "approval_request";
  approvalId: string;
  workerId: string;
  sessionId?: string;
  title: string;
  message: string;
  risk: "low" | "medium" | "high";
}

export interface BridgeApprovalResponse extends BridgeEnvelopeBase {
  type: "approval_response";
  approvalId: string;
  approved: boolean;
}

export type BridgeMessage =
  | WorkerHelloMessage
  | WorkerReadyMessage
  | WorkerHeartbeatMessage
  | BridgeCommandRequest
  | BridgeCommandResponse
  | BridgeAgentEvent
  | BridgeErrorMessage
  | BridgeApprovalRequest
  | BridgeApprovalResponse;

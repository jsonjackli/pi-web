# AI Executor Provider Adapter Contract

Provider adapters let ExecutionRun use Pi, Codex, Claude, Gemini, or a generic CLI without changing ticket APIs.

## Adapter Interface

```ts
export interface ExecutionProviderAdapter {
  provider: AgentProvider;
  start(input: ExecutionProviderStartInput): Promise<ExecutionProviderStartResult>;
  abort(input: ExecutionProviderAbortInput): Promise<void>;
  getState?(input: ExecutionProviderStateInput): Promise<ExecutionProviderState>;
}
```

Start input:

```ts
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
```

Start result:

```ts
export interface ExecutionProviderStartResult {
  sessionId?: string;
  externalRunId?: string;
  result?: unknown;
}
```

## Provider Responsibilities

Adapters are responsible for:

- Starting work in the provided `cwd`.
- Sending `snapshot.generatedPrompt` as the initial task context.
- Emitting normalized timeline events.
- Returning a session or external run id that can be inspected later.
- Supporting abort when the provider exposes cancellation.
- Never mutating `ExecutionTicket` directly.

The executor runner remains responsible for:

- Creating `ExecutionRun`.
- Creating and persisting `ContextSnapshot`.
- Preparing branch/context files.
- Updating run/ticket status.
- Validation, publish, callback, and audit steps.

## Normalized Event Names

Adapters should emit provider-specific details in `payload`, but use stable event names when possible:

- `agent_starting`
- `agent_session_started`
- `model_request_start`
- `model_first_token`
- `tool_execution_start`
- `tool_execution_end`
- `agent_end`
- `run_error`
- `run_interrupted`

## Provider Error Taxonomy

Adapters should throw or emit `run_error` with one of these categories in payload when known:

- `provider_not_ready`
- `model_unavailable`
- `auth_failed`
- `workspace_missing`
- `policy_denied`
- `approval_denied`
- `user_cancelled`
- `timeout`
- `unknown`

## Adding A Provider

To add a second provider:

1. Implement `ExecutionProviderAdapter`.
2. Register it in the provider registry.
3. Ensure the ticket `agentProvider` enum includes the provider.
4. Add UI selection only after the adapter can start and abort.

Ticket, message, snapshot, and run APIs must not gain provider-specific fields. Provider-specific values belong in adapter config or run event payloads.

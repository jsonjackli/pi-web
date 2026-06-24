# AI Executor Worker Bridge V2 Contract

Worker bridge v2 adds task-run commands on top of the existing Pi session bridge. It keeps the current transport envelope and introduces executor-specific request payloads.

## Envelope

All messages use the bridge envelope:

```json
{
  "protocolVersion": 2,
  "type": "command_request",
  "requestId": "uuid",
  "workerId": "worker_123",
  "sessionId": "optional-session-id",
  "name": "executor_start_run",
  "payload": {}
}
```

Workers respond with:

```json
{
  "protocolVersion": 2,
  "type": "command_response",
  "requestId": "uuid",
  "ok": true,
  "data": {}
}
```

Failures use `ok: false` and a stable `error` string.

## Workspace Selection

Workers advertise executable workspaces in `worker_hello` and `worker_heartbeat`:

```json
{
  "workspaceId": "repo-main",
  "name": "Main repo",
  "cwd": "/Users/dev/repo",
  "enabled": true
}
```

The scheduler may route a run to a worker only when the ticket `repo.localPath` matches an enabled workspace root or the ticket explicitly names `workerId` and `workspaceId`.

## Task-Run Commands

### `executor_prepare_workspace`

Prepares git state and context files.

Payload:

```json
{
  "ticketId": "uuid",
  "runId": "uuid",
  "workspaceId": "repo-main",
  "cwd": "/Users/dev/repo",
  "baseBranch": "main",
  "branch": "ai/EX-1234ABCD-abcdef12",
  "contextMarkdown": "# AI Development Execution Context",
  "resourcesJson": "{...}"
}
```

Data:

```json
{
  "branch": "ai/EX-1234ABCD-abcdef12",
  "contextPath": "/Users/dev/repo/.ai-dev/context.md",
  "resourcesPath": "/Users/dev/repo/.ai-dev/resources.json"
}
```

### `executor_start_run`

Starts the provider adapter and streams events as `agent_event`.

Payload:

```json
{
  "ticketId": "uuid",
  "runId": "uuid",
  "provider": "pi",
  "cwd": "/Users/dev/repo",
  "prompt": "full generated prompt",
  "model": { "provider": "zenmux", "modelId": "claude-sonnet-4-6" },
  "toolNames": ["bash", "read", "edit"]
}
```

Data:

```json
{
  "sessionId": "pi-session-id"
}
```

### `executor_abort_run`

Payload:

```json
{
  "runId": "uuid",
  "sessionId": "pi-session-id"
}
```

### `executor_validate`

Payload:

```json
{
  "runId": "uuid",
  "cwd": "/Users/dev/repo",
  "command": "npm test"
}
```

Data:

```json
{
  "exitCode": 0,
  "summary": "tests passed",
  "outputTail": "last bounded output chunk"
}
```

### `executor_publish`

Payload:

```json
{
  "runId": "uuid",
  "cwd": "/Users/dev/repo",
  "branch": "ai/EX-1234ABCD-abcdef12",
  "commitMessage": "EX-1234ABCD: implement SSO",
  "push": true,
  "createPr": true
}
```

Data:

```json
{
  "commitSha": "abcdef123",
  "prUrl": "https://github.com/org/repo/pull/42",
  "changedFiles": ["src/auth.ts"]
}
```

## Event Stream

Workers send normal `agent_event` messages. Executor-specific event names:

- `executor.workspace_prepared`
- `executor.context_persisted`
- `executor.agent_started`
- `executor.validation_started`
- `executor.validation_completed`
- `executor.publish_started`
- `executor.publish_completed`
- `executor.interrupted`

## Idempotency

Every command payload may include `idempotencyKey`. Workers must return the previous result for a repeated key when the original command completed. Non-idempotent delivery actions such as push and PR creation require idempotency keys.

## Approval

Workers must emit `approval_request` before high-risk operations when policy requires it. Push, PR creation, destructive shell commands, writes outside the ticket workspace, and secret-like path access are never silently allowed in production policy.

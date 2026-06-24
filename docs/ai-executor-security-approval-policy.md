# AI Executor Security And Approval Policy

The executor runs code-changing agents. Production safety relies on workspace boundaries, command risk classification, approvals, redaction, audit logs, and role checks.

## Policy Levels

### `local-dev`

For a single trusted developer machine.

- Read/write inside configured workspace: allow.
- Shell commands: ask by default.
- Network: allow.
- Push/PR: ask.
- Secret-like paths: deny.

### `team-default`

For shared team usage.

- Read inside workspace: allow.
- Write inside workspace: ask unless command is generated context files.
- Shell commands: ask.
- Network: ask for unknown destinations.
- Push/PR: ask with high risk.
- Secret-like paths: deny.
- Writes outside workspace: deny.

### `locked-down`

For regulated or production-connected repositories.

- Read inside workspace: allow unless denied path.
- Write inside workspace: ask.
- Shell commands: ask or deny by allowlist.
- Network: deny unless allowlisted.
- Push/PR: ask with high risk and role check.
- Secret-like paths: deny.
- Writes outside workspace: deny.

## Risk Levels

- `low`: read-only metadata, list files, inspect git status.
- `medium`: workspace writes, package install, test execution, local server start.
- `high`: destructive shell, credential-adjacent paths, network upload, push, PR creation, deploy, production callbacks.

## Command Classifier

The classifier evaluates:

- Command type: shell, read, write, edit, network, push, PR, callback.
- Target path: inside allowed root, denied path, secret-like filename.
- Command text: destructive patterns, pipe-to-shell, privilege escalation.
- Destination: external network host, git remote, callback URL.
- Ticket state: whether the action matches the current run phase.

Decision:

```ts
type PolicyDecision =
  | { action: "allow" }
  | { action: "ask"; risk: "low" | "medium" | "high"; reason: string }
  | { action: "deny"; reason: string };
```

## Approval Records

Approval records must persist:

- `approvalId`
- `ticketId`
- `runId`
- `workerId`
- `sessionId`
- `risk`
- `title`
- `message`
- `status`
- `createdAt`
- `resolvedAt`
- resolver identity when authentication exists

Denied approvals are terminal for that command and should be visible in the run timeline.

## Redaction

Logs, snapshots, callbacks, and audit entries must redact:

- API keys and bearer tokens.
- SSH private keys.
- Common `.env` secret values.
- Provider keys.
- Worker secrets.
- Cookie/session headers.

Redaction must happen before persistence. Raw command output should be bounded and redacted.

## Audit Log

Audit records should cover:

- Ticket creation/edit/delete.
- Run creation/status changes.
- Snapshot creation and context file writes.
- Worker connect/disconnect/revoke.
- Command request/response.
- Approval request/response.
- Push/PR/callback attempts.

Audit logs must be queryable without revealing secrets.

## Roles

Initial role model:

- `viewer`: read tickets, runs, snapshots.
- `developer`: create tickets, add feedback, start local runs.
- `maintainer`: approve writes, validation, push, PR.
- `admin`: configure workers, policies, callbacks, revoke workers.

Until authentication is available, local development mode treats the current operator as `admin` and records role checks as pending production integration.

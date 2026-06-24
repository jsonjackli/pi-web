# AI Executor Requirement-System Contract

This contract defines how an upstream requirement system creates, opens, refreshes, and receives status from AI Executor tickets.

## Inbound Entry Link

Open the executor with prefilled ticket data:

```text
/executor?requirementId=REQ-123&title=Implement%20SSO&repoUrl=https%3A%2F%2Fgithub.com%2Forg%2Frepo&localPath=/Users/dev/repo
```

Supported query parameters:

- `requirementId`: stable upstream requirement id.
- `title`: human-readable requirement title.
- `repoUrl`: source repository URL.
- `localPath`: local workspace path for execution.
- `baseBranch`: optional base branch.

The executor treats query parameters as draft input. A ticket is only persisted after the user creates it or an API call creates it.

## Create Ticket API

```http
POST /api/executor/tickets
content-type: application/json
```

```json
{
  "tenantId": "tenant-a",
  "sourceRequirementId": "REQ-123",
  "title": "Implement SSO",
  "goal": "Add SAML SSO login for enterprise customers.",
  "acceptanceCriteria": "- SAML login works\n- Existing password login still works",
  "repo": {
    "repoUrl": "https://github.com/org/repo",
    "localPath": "/Users/dev/repo",
    "baseBranch": "main",
    "validationCommand": "npm test"
  },
  "resourceRefs": [
    {
      "id": "req-doc",
      "type": "requirement",
      "title": "Requirement detail",
      "url": "https://requirements.example.com/REQ-123"
    }
  ]
}
```

Response:

```json
{
  "ticket": {
    "id": "uuid",
    "key": "EX-1234ABCD",
    "sourceRequirementId": "REQ-123",
    "status": "ready"
  }
}
```

Validation errors return `400` with `{ "error": "..." }`. Missing tickets return `404`.

## Requirement Webhook API

Requirement systems can create tickets through the dedicated webhook endpoint. It accepts the same core payload as `POST /api/executor/tickets`, plus `tenantId` either in the JSON body or the `x-requirement-tenant` header.

```http
POST /api/executor/requirements/webhook
content-type: application/json
authorization: Bearer <optional token>
x-pi-signature: sha256=<optional hmac>
x-requirement-tenant: tenant-a
```

Production webhook auth can be configured with:

- `PI_EXECUTOR_REQUIREMENT_WEBHOOK_TOKEN`: requires `Authorization: Bearer <token>`.
- `PI_EXECUTOR_REQUIREMENT_WEBHOOK_SECRET`: requires `x-pi-signature` or `x-hub-signature-256` with `sha256=<hmac>` over the raw request body.
- `PI_EXECUTOR_ALLOWED_TENANTS`: comma-separated allowlist checked against `tenantId` or `x-requirement-tenant`.

## Open Existing Ticket

The upstream system should store the executor `ticket.id` after creation and reopen it with:

```text
/executor?ticket=<ticket-id>
```

If the upstream system only has `sourceRequirementId`, it may list tickets and match the requirement id:

```http
GET /api/executor/tickets
```

## Add Feedback

```http
POST /api/executor/tickets/{ticketId}/messages
content-type: application/json
```

```json
{
  "authorName": "Requirement reviewer",
  "content": "Please also update the audit log copy."
}
```

Adding feedback to a completed or PR-created ticket moves it to `needs_revision`.

## Start Or Continue Execution

```http
POST /api/executor/tickets/{ticketId}/runs
content-type: application/json
```

```json
{
  "message": "Continue from reviewer feedback."
}
```

Every run creates a fresh immutable `ContextSnapshot`. The latest ticket discussion and previous run summary are included in the generated context.

## Status Callback Contract

When callbacks are configured, the executor sends status updates to the requirement system as JSON:

```json
{
  "eventId": "uuid",
  "eventType": "run.completed",
  "ticketId": "uuid",
  "ticketKey": "EX-1234ABCD",
  "tenantId": "tenant-a",
  "sourceRequirementId": "REQ-123",
  "runId": "uuid",
  "status": "completed",
  "summary": "Implemented SAML SSO and updated tests.",
  "prUrl": "https://github.com/org/repo/pull/42",
  "commitSha": "abcdef123",
  "failureReason": null,
  "occurredAt": "2026-06-24T10:00:00.000Z"
}
```

Callback receivers must be idempotent by `eventId`. Transient `5xx` failures may be retried. Permanent `4xx` failures are stored as callback audit entries for manual retry.

## Resource Fetch Contract

Resource references are copied into every snapshot. If a resource `url` is reachable through an enabled adapter, the fetched body is embedded into `resources.json` so replay does not depend on mutable external state.

Supported MVP resource types:

- `requirement`: requirement detail page or JSON endpoint.
- `knowledge`: knowledge-base article or export URL.
- `prototype`: prototype/spec URL.
- `document`: HTTP(S), `file://`, or local text/markdown/json document path.
- `repository`: repository metadata reference.
- `other`: copied as metadata only unless a URL can be fetched safely.

Authenticated resource fetch can be configured with `PI_EXECUTOR_RESOURCE_AUTH_JSON`. Keys are URL origins or hostnames. Values are either a bearer token string or a header object:

```json
{
  "https://requirements.example.com": "req-system-token",
  "knowledge.example.com": {
    "authorization": "Bearer kb-token",
    "x-api-key": "kb-api-key"
  }
}
```

The executor injects these headers only during fetch and does not persist them into snapshots. It must not scrape browser cookies silently.

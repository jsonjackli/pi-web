# Local Worker Bridge Implementation Plan

## Goal

Enable pi-web to run as a cloud UI/control plane while a local worker runs the actual Pi Agent runtime against the user's local filesystem, shell, session files, model credentials, and project workspace.

Current behavior:

```text
Browser -> pi-web Next.js server -> in-process AgentSession -> server filesystem/shell
```

Target behavior:

```text
Browser -> cloud pi-web -> bridge broker -> local worker -> local AgentSession -> local filesystem/shell
```

## Working Rules

- Keep local mode working throughout the migration.
- Prefer additive abstractions before moving behavior.
- Do not make the browser aware of local vs remote runtime unless a UI state requires it.
- After each implementation step, update this document's checklist.
- After each implementation step, run verification and record the result here.
- Do not start a new phase until the previous phase's acceptance checks pass.

## Phase 1: Runtime Abstraction

Status: Complete

Purpose: Decouple API routes from direct `rpc-manager` access so remote worker support can be introduced behind the same interface.

Tasks:

- [x] Add `AgentRuntime` interface.
- [x] Add `RuntimeSessionHandle` interface.
- [x] Add local runtime implementation that wraps the current `rpc-manager`.
- [x] Add runtime provider entrypoint.
- [x] Route `/api/agent/new` through runtime provider.
- [x] Route `/api/agent/[id]` through runtime provider.
- [x] Route `/api/agent/[id]/events` through runtime provider.
- [x] Route `/api/sessions/[id]?includeState` through runtime provider.
- [x] Route session destroy on delete through runtime provider.
- [x] Add initial bridge protocol type definitions.

Acceptance checks:

- [x] `node_modules/.bin/tsc --noEmit`
- [x] `npm run lint`
- [x] Manual smoke test: create a local session.
- [x] Manual smoke test: continue an existing local session.
- [x] Manual smoke test: SSE streaming still updates UI.
- [x] Manual smoke test: model switch still works.
- [x] Manual smoke test: tool preset switch still works.

Notes:

- `PI_RUNTIME_MODE=remote|hybrid` now uses the remote/hybrid runtime provider; hybrid prefers an online worker for new sessions and falls back to local.
- The current Next version does not support the documented `next lint` invocation in this repo; `npm run lint` is the working lint command.

## Phase 2: Bridge Protocol And Broker Skeleton

Status: Complete

Purpose: Add the cloud-side broker primitives without changing user-visible behavior.

Tasks:

- [x] Finalize `lib/bridge/protocol.ts` request/response/event payload shapes.
- [x] Add worker registry.
- [x] Add session router mapping `sessionId -> workerId`.
- [x] Add in-process bridge event bus.
- [x] Add command request timeout handling.
- [x] Add worker heartbeat model.
- [x] Add broker diagnostics types.
- [x] Add unit-level tests or focused integration harness for broker message routing if the repo test setup allows it.

Acceptance checks:

- [x] `node_modules/.bin/tsc --noEmit`
- [x] `npm run lint`
- [x] Broker can register/unregister a fake worker in a local harness.
- [x] Broker can route a fake command and receive a fake response.
- [x] Broker can publish a fake agent event to a session subscriber.

## Phase 3: Local Worker Package

Status: Complete

Purpose: Add a local process that connects outbound to the cloud broker and runs `AgentSession` locally.

Tasks:

- [x] Add worker package/source layout.
- [x] Add worker CLI entrypoint.
- [x] Add worker config loading.
- [x] Add WebSocket bridge client.
- [x] Add HTTP long-poll bridge client for standard Next.js dev/start deployments.
- [x] Move or reuse local runtime/session management logic inside worker.
- [x] Implement worker command handlers:
  - [x] `start_session`
  - [x] `send_command`
  - [x] `get_state`
  - [x] `list_sessions`
  - [x] `get_session`
  - [x] `get_context`
  - [x] `delete_session`
  - [x] `rename_session`
- [x] Forward `AgentSession.subscribe()` events to cloud.
- [x] Add worker reconnect loop.
- [x] Add worker version/protocol compatibility check.
- [x] Add runnable worker CLI/build path.

Acceptance checks:

- [x] `node_modules/.bin/tsc --noEmit`
- [x] `npm run lint`
- [x] `npm run worker:build`
- [x] Worker can start and connect to local broker.
- [x] Worker can create a local session through bridge.
- [x] Worker can send a non-LLM command through bridge.
- [x] Worker can send a prompt through bridge.
- [x] Worker can stream agent events through bridge.

## Phase 4: Remote Runtime

Status: Complete

Purpose: Implement cloud-side `AgentRuntime` backed by a connected worker.

Tasks:

- [x] Add `RemoteWorkerRuntime`.
- [x] Implement `startSession()` via bridge command.
- [x] Implement `sendCommand()` via bridge command.
- [x] Implement `getState()` via bridge command.
- [x] Implement `subscribe()` via bridge event bus.
- [x] Implement `destroySession()` via bridge command.
- [x] Update runtime provider to instantiate remote runtime for `PI_RUNTIME_MODE=remote`.
- [x] Define hybrid routing behavior for local vs remote sessions.

Acceptance checks:

- [x] `node_modules/.bin/tsc --noEmit`
- [x] `npm run lint`
- [x] Remote mode can create a session via worker.
- [x] Remote mode can continue a session via worker.
- [x] Remote mode SSE works from worker events in harness.
- [x] Remote mode returns clear errors when no worker is online.

## Phase 5: Remote Session Browsing

Status: Complete

Purpose: Make sessions and contexts come from the local worker when in remote mode.

Tasks:

- [x] Add runtime-level session listing interface.
- [x] Add runtime-level session detail interface.
- [x] Add runtime-level session context interface.
- [x] Route `/api/sessions` through runtime in remote mode.
- [x] Route `/api/sessions/[id]` through runtime in remote mode.
- [x] Route `/api/sessions/[id]/context` through runtime in remote mode.
- [x] Route session rename/delete through runtime in remote mode.
- [x] Preserve local file/session behavior in local mode.

Acceptance checks:

- [x] `node_modules/.bin/tsc --noEmit`
- [x] `npm run lint`
- [x] Remote session list loads from worker.
- [x] Remote session context loads from worker.
- [x] Remote branch navigation still works.
- [x] Remote fork behavior is defined and tested.

## Phase 6: Worker Pairing And Management UI

Status: Complete

Purpose: Let users securely pair and manage local workers from cloud pi-web.

Tasks:

- [x] Add pairing token creation API.
- [x] Add pairing token expiry.
- [x] Add worker secret issuance.
- [x] Add worker revoke API.
- [x] Add worker list/status API.
- [x] Add worker status UI.
- [x] Add copyable worker connect command.
- [x] Add HTTP polling bridge endpoints for worker pairing/runtime traffic.
- [x] Show online/offline/last seen/protocol version.

Acceptance checks:

- [x] `node_modules/.bin/tsc --noEmit`
- [x] `npm run lint`
- [x] User can create a pairing token.
- [x] Worker can pair with token.
- [x] Worker can reconnect with long-lived secret.
- [x] User can revoke a worker.

## Phase 7: Local Safety Policy And Approvals

Status: Complete

Purpose: Add guardrails before this can be trusted for real development workflows.

Tasks:

- [x] Add worker `allowedRoots`.
- [x] Add worker `denyPaths`.
- [x] Add sensitive-file defaults for `.env`, SSH keys, and token-like filenames.
- [x] Add bash policy evaluation.
- [x] Add write/edit policy evaluation.
- [x] Add approval request event.
- [x] Add approval response command.
- [x] Add cloud approval UI.
- [x] Add approval audit log.

Acceptance checks:

- [x] `node_modules/.bin/tsc --noEmit`
- [x] `npm run lint`
- [x] Sensitive paths are denied or require approval.
- [x] Risky bash commands are denied or require approval.
- [x] Approval request blocks execution until approved/denied.
- [x] Denied approval cleanly reports to the agent/UI.

## Phase 8: Reliability Hardening

Status: Complete

Purpose: Handle distributed failure modes introduced by the bridge.

Tasks:

- [x] Add per-session command queue.
- [x] Add request retry/timeout policy.
- [x] Add worker disconnect handling.
- [x] Add worker reconnect session resync.
- [x] Add browser SSE reconnect behavior for remote sessions.
- [x] Add command idempotency keys where needed.
- [x] Add active-session reconciliation after cloud restart.
- [x] Add clear offline errors in UI.

Acceptance checks:

- [x] `node_modules/.bin/tsc --noEmit`
- [x] `npm run lint`
- [x] Worker disconnect does not silently drop a prompt.
- [x] Worker reconnect restores session list.
- [x] Page refresh during remote streaming recovers state.
- [x] Abort reaches the worker during active generation.

## Phase 9: Productionization

Status: Complete

Purpose: Prepare the bridge architecture for multi-user or larger internal deployment.

Tasks:

- [x] Decide whether broker stays in-process or becomes a separate service.
- [x] Add persistent worker/session route storage.
- [x] Add Redis/pubsub or equivalent event distribution if horizontally scaling.
- [x] Add audit log persistence.
- [x] Add rate limits and cost/usage tracking.
- [x] Add worker secret encryption at rest.
- [x] Add protocol backward compatibility policy.
- [x] Add worker upgrade strategy.
- [x] Add deployment documentation.

Acceptance checks:

- [x] Production deployment guide reviewed.
- [x] Multi-worker routing tested.
- [x] Cloud restart behavior tested.
- [x] Worker secret revoke tested.
- [x] Audit log contains commands, approvals, and session ownership changes.

## Phase 10: Real DS LLM Streaming Stress Test

Status: Complete

Purpose: Validate the local and remote-worker runtime paths with real DS/deepseek model streaming, not fake events or non-LLM commands.

Tasks:

- [x] Add reusable LLM streaming stress runner.
- [x] Discover DS/deepseek model through `/api/models`.
- [x] Run local runtime real DS long-output prompt.
- [x] Run local runtime real DS tool-read prompt.
- [x] Run local runtime real DS file-edit prompt.
- [x] Run local runtime real DS multi-turn prompts.
- [x] Run remote worker real DS long-output prompt.
- [x] Run remote worker real DS tool-read prompt.
- [x] Run remote worker real DS file-edit prompt.
- [x] Run remote worker real DS multi-turn prompts.
- [x] Verify SSE reconnect during real remote streaming.
- [x] Verify abort during real remote streaming.
- [x] Verify worker reconnect after real remote streaming.
- [x] Verify approval approve/deny with real remote worker.
- [x] Write generated stress report.

Acceptance checks:

- [x] `node_modules/.bin/tsc --noEmit`
- [x] `npm run lint`
- [x] `npm run worker:build`
- [x] `npm run stress:llm`
- [x] `docs/real-llm-streaming-stress-report.md` records final pass/fail/block status.
- [x] Unchecked-checkbox and in-progress-status scan returns no matches.

## Phase 11: Multi-Workspace Worker And Company Model Policy

Status: Complete

Purpose: Let one runtime Mac expose multiple workspaces to the Web control plane, route new sessions to the selected worker workspace, and let the Web control plane enforce the company model policy shown to users.

Tasks:

- [x] Extend worker hello/heartbeat with `workspaces[]`.
- [x] Persist worker workspace metadata in the bridge registry.
- [x] Route new remote sessions by selected `workerId/workspaceId/cwd`.
- [x] Preserve `workerId/workspaceId/cwd/model` in session routes for follow-up commands and forks.
- [x] Add runtime setup page controls for adding/removing multiple workspaces.
- [x] Add worker-side workspace allowlist validation for session starts and remote file reads.
- [x] Show worker workspaces in the Workers panel.
- [x] Show online/offline worker workspaces in the left project selector.
- [x] Allow remote workspace Explorer list/read through bridge file commands.
- [x] Add Web-side company model policy enforcement for model list, default model, and `set_model`.
- [x] Disable the model selector UI when company policy forces one model.
- [x] Add Web-side OpenAI-compatible LLM proxy authenticated by long-lived worker secrets.
- [x] Auto-install worker Pi provider config that points the company provider to the Web LLM proxy.

Acceptance checks:

- [x] `node_modules/.bin/tsc --noEmit`
- [x] `npm run lint`
- [x] `npm run worker:build`
- [x] `npm run worker:pack`

Known boundary:

- [x] Company model selection is centrally enforced by Web policy, and worker LLM traffic can use the Web-hosted OpenAI-compatible proxy. Provider-specific non-OpenAI APIs still need a gateway-compatible upstream or a provider-specific adapter.

## Open Decisions

- [x] Should the broker be embedded in the Next server for MVP, or run as a separate Node service from the start? Decision: embed for MVP; split to a dedicated `pi-bridge` service before horizontal scaling.
- [x] Should worker sessions be mirrored in cloud storage, or should the worker remain the only session authority? Decision: worker remains authoritative; cloud stores only route/index metadata in production.
- [x] Should model credentials live only on the worker, or can cloud-managed credentials be forwarded? Decision: keep model credentials on the worker for local-runtime mode; do not forward cloud secrets by default.
- [x] How should company model policy work for multi-workspace remote workers? Decision: Web enforces the model list/default/selection and exposes an OpenAI-compatible LLM proxy authenticated by worker secrets.
- [x] Should approvals happen in cloud UI, local worker UI, or both? Decision: cloud UI first for a unified review flow; local UI can be added later for offline/local-only runs.
- [x] What should hybrid mode's session ownership rules be? Decision: known remote routes use remote; otherwise local handles existing sessions; new sessions prefer an online worker and fall back local.

## Verification Log

- 2026-06-19: Phase 1 implementation typechecked with `node_modules/.bin/tsc --noEmit`.
- 2026-06-19: Phase 1 implementation linted with `npm run lint`.
- 2026-06-19: Phase 2 implementation typechecked with `node_modules/.bin/tsc --noEmit`.
- 2026-06-19: Phase 2 implementation linted with `npm run lint`.
- 2026-06-19: Phase 2 broker harness passed by compiling `lib/bridge/harness.ts` to `/tmp/pi-web-bridge-harness` and running `runBridgeBrokerHarness()`.
- 2026-06-19: Phase 3 worker skeleton typechecked with `node_modules/.bin/tsc --noEmit`.
- 2026-06-19: Phase 3 worker skeleton linted with `npm run lint`.
- 2026-06-19: Phase 4 remote runtime skeleton typechecked with `node_modules/.bin/tsc --noEmit`.
- 2026-06-19: Phase 4 remote runtime skeleton linted with `npm run lint`.
- 2026-06-19: Phase 4 offline-worker path verified by compiling `lib/remote-worker-runtime.ts` to `/tmp/pi-web-remote-runtime` and confirming `startSession()` reports `No local worker is online`.
- 2026-06-19: Bridge WebSocket server handshake verified with `runBridgeWebSocketHarness()`.
- 2026-06-19: Phase 4 remote runtime fake-worker harness verified `startSession()`, `session.send()`, and event subscription.
- 2026-06-19: Phase 5 runtime/session API changes typechecked with `node_modules/.bin/tsc --noEmit`.
- 2026-06-19: Phase 5 runtime/session API changes linted with `npm run lint`.
- 2026-06-19: Phase 5 remote session list/context verified through `runRemoteWorkerRuntimeHarness()`.
- 2026-06-19: Phase 4 hybrid routing implemented: remote route wins when known, otherwise local runtime handles the session; new hybrid sessions prefer an online worker and fall back local.
- 2026-06-19: Phase 5 remote fork route binding verified through `runRemoteWorkerRuntimeHarness()`.
- 2026-06-19: Phase 6 pairing/status APIs and Workers modal typechecked with `node_modules/.bin/tsc --noEmit`.
- 2026-06-19: Phase 6 pairing/status APIs and Workers modal linted with `npm run lint`.
- 2026-06-19: Phase 7 worker policy scaffold typechecked with `node_modules/.bin/tsc --noEmit`.
- 2026-06-19: Phase 7 worker policy scaffold linted with `npm run lint`.
- 2026-06-19: Phase 8 per-session bridge command queue typechecked with `node_modules/.bin/tsc --noEmit`.
- 2026-06-19: Phase 8 per-session bridge command queue linted with `npm run lint`.
- 2026-06-19: Phase 8 bridge harness verified command routing still works with queued command tracking.
- 2026-06-19: Phase 9 deployment guide added at `docs/local-worker-bridge-deployment.md`.
- 2026-06-19: Open architecture decisions recorded in this plan.
- 2026-06-19: Dev server started on `http://localhost:30142`; `/api/workers` and `/api/workers/pairing` smoke checks passed.
- 2026-06-19: HTTP polling transport added and verified with `runBridgePollingHarness()`; broker command requests are delivered through poll and responses resolve pending commands.
- 2026-06-19: Remote-mode HTTP API smoke verified pairing, `/api/bridge/connect`, `/api/bridge/poll`, `/api/bridge/message`, and `/api/agent/new` command routing with a fake HTTP worker.
- 2026-06-19: Added `pi-worker` CLI build path; `npm run worker:build` passed.
- 2026-06-19: Real `bin/pi-worker.js` process paired over HTTP polling and appeared in `/api/workers`.
- 2026-06-19: Real worker end-to-end verified without LLM spend: `PI_RUNTIME_MODE=remote` `/api/sessions` loaded through the worker, and `/api/agent/new` with `type:"get_state"` created a local AgentSession through the worker.
- 2026-06-19: Added persistent bridge state/audit/event journal storage, worker secret hashing/encryption, command rate limiting, command idempotency, active session reconciliation, approval request/response APIs, and approval/audit UI.
- 2026-06-19: Production harness passed for persisted route reload, reconnect session reconciliation, approval approve/deny delivery, offline prompt error, abort routing, multi-worker routing, and audit log writes.
- 2026-06-19: Local-mode smoke passed on `http://localhost:30143`: create session via `get_state`, continue same session, `/api/models`, `get_tools`, and SSE endpoint returned `text/event-stream`.
- 2026-06-19: Remote-mode long-lived secret smoke passed on `http://localhost:30144`: pair token exchanged for `worker_...` secret, reconnect with secret succeeded, approval request listed in `/api/approvals`, approval response delivered via worker poll, audit endpoint returned entries.
- 2026-06-19: Real remote worker smoke passed on `http://localhost:30144`: `bin/pi-worker.js` paired over HTTP polling, `/api/sessions` loaded through worker, `/api/agent/new` with `get_state` created a local AgentSession, remote SSE endpoint returned `text/event-stream`.
- 2026-06-19: Fake-worker no-LLM prompt/SSE smoke passed: remote `/api/agent/new` delivered a `prompt` command through bridge, and worker `agent_event` reached `/api/agent/[id]/events`.
- 2026-06-20: Added real DS streaming stress runner at `scripts/llm-stream-stress.mjs` and `npm run stress:llm`.
- 2026-06-20: Real DS stress exposed bridge hot paths; fixed remote worker selection after reconnect, worker secret export for long-lived reconnect validation, worker outbound event backpressure with coalesced `message_update`, and bridge event journal incremental polling/rotation.
- 2026-06-20: Real DS LLM streaming stress passed with `deepseek/deepseek-v4-flash`: local long-output/tool-read/file-edit/five-turn context passed; remote worker long-output/tool-read/file-edit/five-turn context passed; SSE reconnect, abort, worker long-lived-secret reconnect, approval approve/deny, session readback, workers state, and audit log all passed.
- 2026-06-20: `docs/real-llm-streaming-stress-report.md` written with final `Status: passed`, session ids, timings, update counts, tool-call counts, and raw JSON.
- 2026-06-20: Phase 11 multi-workspace worker and company model policy implementation passed `node_modules/.bin/tsc --noEmit`, `npm run lint`, `npm run worker:build`, and `npm run worker:pack`.

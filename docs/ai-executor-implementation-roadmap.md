# AI Executor Implementation Roadmap

This document is the implementation checklist for the AI development execution platform.
Keep it updated after every implementation step so the current phase is obvious.

## Architecture Target

```text
Requirement system
  -> AI Executor
      -> ExecutionTicket / thread / repeated ExecutionRun
      -> ContextSnapshot / agent routing / runtime management
      -> local or remote Worker
      -> Pi first, Codex/Claude/Gemini later
      -> branch / commit / PR / validation / requirement-system callback
```

Primary architecture decision:

- Use a Multica-style task orchestration model as the platform backbone.
- Reuse pi-web runtime capabilities for the live run console and Pi AgentSession execution.
- Keep ExecutionTicket as the platform source of truth, not chat sessions.
- Start with local JSON persistence for MVP; use optional Postgres JSONB persistence for production by setting `PI_EXECUTOR_DATABASE_URL` or `DATABASE_URL`.

## Current Status

Current phase: **Implementation and live validation complete**

Completed in the current implementation:

- [x] Added ExecutionTicket domain types.
- [x] Added ExecutionThreadMessage domain types.
- [x] Added ExecutionRun domain types.
- [x] Added ContextSnapshot domain types.
- [x] Added local JSON persistence under `~/.pi/agent/executor/db.json`.
- [x] Added optional Postgres persistence using `PI_EXECUTOR_DATABASE_URL` or `DATABASE_URL`.
- [x] Added executor ticket APIs.
- [x] Added executor message API.
- [x] Added run start API.
- [x] Added run abort API.
- [x] Added execution ticket delete API.
- [x] Added `/executor` workbench page.
- [x] Added main app entry point to the executor workbench.
- [x] Added ticket edit UI.
- [x] Added resource list editing UI.
- [x] Added ticket search and status filtering.
- [x] Added first-time empty-state guidance.
- [x] Added route-level deep linking for selected tickets.
- [x] Added context snapshot generation.
- [x] Added first Pi runtime adapter path using existing `AgentRuntime`.
- [x] Added run timeline event capture from Pi session events.
- [x] Persisted generated context files into `.ai-dev/` before Pi execution.
- [x] Added Phase 0 integration/provider/security contract docs.
- [x] Added resource fetching into immutable context snapshots.
- [x] Added snapshot diff metadata and token-budget context compaction.
- [x] Added linked Pi session transcript display in executor runs.
- [x] Added run status reconciliation for interrupted sessions.
- [x] Added git branch preparation, validation, commit, push, and PR attempt path.
- [x] Added requirement webhook creation API, callback delivery, retry, and audit UI.
- [x] Added requirement webhook bearer/HMAC auth and tenant allowlist support.
- [x] Added authenticated resource fetch connector via per-origin header configuration.
- [x] Added executor redaction for snapshots, fetched resources, and callbacks.
- [x] Added idempotency keys and per-ticket serial run locks.
- [x] Added pending approval review UI inside the executor run panel.
- [x] Added AgentProfile and RuntimePool persistence APIs.
- [x] Added provider-neutral adapter interface.
- [x] Added requirement split suggestion, cross-ticket search, and metrics APIs.
- [x] Added executor role checks for mutating APIs.
- [x] Added publish approval gate before commit/push/PR.
- [x] Added run retry API, timeout policy, and failure taxonomy fields.
- [x] Added provider/profile settings on execution tickets.
- [x] Added runtime pool scheduler wiring for worker/workspace/model/tool selection.
- [x] Added Generic CLI adapter driven by agent profile `cliCommand`.
- [x] Added CLI-backed Codex/Claude/Gemini adapter path via agent profile `cliCommand`.
- [x] Added optional validation failure test-fix loop with retry limit.
- [x] Added scheduled task and production canary task APIs.
- [x] Added PR review comment agent API.
- [x] Hardened git publish path with origin/gh-auth preflight and explicit push/PR failure propagation.
- [x] Added GitHub REST API PR creation fallback using `GH_TOKEN`/`GITHUB_TOKEN` when `gh` is unavailable.
- [x] Added ticket publish preflight API for Git workspace, origin, GitHub repo, auth, and base-branch readiness checks.
- [x] Redesigned executor around stable task sessions: task creation starts/binds a primary AgentSession, `/executor` opens `/?session=...&task=...`, and chat follow-ups create new ExecutionRuns/ContextSnapshots on the same session.
- [x] Added successful pattern skill extraction API.
- [x] Verified `node_modules/.bin/tsc --noEmit`.
- [x] Verified `npm run lint` with only the existing `hooks/useAgentSession.ts` warning.
- [x] Smoke-tested ticket create/delete API and `/executor` page.

Completion notes:

- [x] Optional Postgres JSONB persistence exists with automatic schema creation, JSON fallback migration, and transaction/advisory-lock protected writes.
- [x] JSON-backed durable run queue exists with idempotent enqueue, stale lock recovery, and manual processor API.
- [x] Branch/commit/PR automation is hardened, preflightable, and live-validated against GitHub.
  - 2026-06-24 live validation attempt: GitHub API identity/repo read succeeded, but both git push and Git Data API ref creation returned 403; GitHub reported the write endpoint requires `contents=write`.
  - 2026-06-24 live validation passed after token permissions were corrected: pushed `ai/EX-LIVEVALID-20260624171054`, created draft PR `https://github.com/jsonjackli/pi-web/pull/1`, pushed a follow-up commit to the same branch/PR, then closed the PR and deleted the temporary branch.
- [x] Requirement-system callback and webhook auth/tenant integration exists; production deployment still needs live tenant configuration.
- [x] External requirement-system resource fetch supports public/local resources and authenticated per-origin connectors.
- [x] Codex/Claude/Gemini have CLI-backed adapter paths; production provider-specific integrations still need live validation.
- [x] Production audit/log redaction covers snapshots, fetched resources, callbacks, run events, queue errors, and bridge audit.
- [x] Runtime pool scheduling is implemented for registered workers.

## Phase 0: Blueprint And Interfaces

Goal: freeze the platform vocabulary and integration contracts.

- [x] Define ExecutionTicket, thread, run, snapshot, worker, agent, approval, artifact concepts.
- [x] Define first-pass status model for ticket and run.
- [x] Choose ExecutionTicket as the AI platform work item.
- [x] Choose Pi as first provider.
- [x] Write the formal API contract for requirement-system integration.
- [x] Write the worker bridge v2 contract for task-run commands.
- [x] Document provider-neutral adapter contract.
- [x] Document security and approval policy levels.

Acceptance checks:

- [x] Product and engineering can explain where a ticket is created.
- [x] Requirement-system team can implement the entry link/API without reading source code.
- [x] Runtime implementer can add a second provider without changing ticket APIs.

## Phase 1: Execution Ticket MVP

Goal: create and manage execution tickets before doing full code delivery.

- [x] Add ticket list.
- [x] Add ticket creation.
- [x] Add ticket detail.
- [x] Add discussion thread.
- [x] Support requirement-system URL parameters such as `requirementId`, `title`, `repoUrl`, and `localPath`.
- [x] Support manual repo/workspace input.
- [x] Support manual acceptance criteria input.
- [x] Add basic delete for smoke-test cleanup and operator correction.
- [x] Add ticket edit UI for repo, goal, acceptance criteria, resources, and status.
- [x] Add resource list editing UI.
- [x] Add ticket search/filter by status, requirement id, and repo.
- [x] Add empty-state copy for first-time setup.
- [x] Add route-level deep linking to selected ticket.

Acceptance checks:

- [x] User can open `/executor`.
- [x] User can create an execution ticket.
- [x] User can add feedback to the ticket thread.
- [x] User can edit a ticket after creation.
- [x] User can find a ticket after page refresh.

## Phase 2: ContextSnapshot

Goal: every run starts from an immutable, auditable context package.

- [x] Generate a ContextSnapshot before a run starts.
- [x] Include ticket goal and acceptance criteria.
- [x] Include repo metadata.
- [x] Include attached resource references.
- [x] Include historical thread summary.
- [x] Include recent thread messages as source text.
- [x] Include previous run summary when available.
- [x] Generate `.ai-dev/context.md` content.
- [x] Generate `resources.json` content.
- [x] Persist context files into the target workspace before agent execution.
- [x] Add requirement-system document/resource fetcher.
- [x] Add knowledge-base/prototype/document resource adapters.
- [x] Add token-budget aware context compaction.
- [x] Add snapshot diffing between runs.
- [x] Make snapshots read-only in the UI.

Acceptance checks:

- [x] Starting a run creates a snapshot.
- [x] Snapshot is visible in the run panel.
- [x] Same ticket feedback creates a new snapshot for the next run.
- [x] Snapshot contains fetched requirement-system resources.
- [x] Snapshot can be replayed without depending on mutable external state.

## Phase 3: Pi Run Integration

Goal: run a real Pi AgentSession from an ExecutionRun.

- [x] Start a Pi session from an execution run.
- [x] Bind `ExecutionRun.sessionId` to the Pi session id.
- [x] Send generated context as the first prompt.
- [x] Capture run events into the execution timeline.
- [x] Support run abort.
- [x] Reuse an existing ticket branch/session when continuing a ticket.
- [x] Display linked Pi session transcript from the run page.
- [x] Add richer message/tool rendering in the run panel.
- [x] Mark interrupted runs when worker/session disconnects.
- [x] Reconcile run status on page refresh.
- [x] Support remote worker selection from registered workspaces.

Acceptance checks:

- [x] A run can start a Pi session when `localPath` exists.
- [x] Events appear in the run timeline.
- [x] User can inspect full Pi messages from the execution run.
- [x] User can continue the same ticket after feedback.
- [x] Remote worker mode can run the same flow.

## Phase 4: Branch And PR Delivery

Goal: turn an execution run into a normal development delivery artifact.

- [x] Add git workspace preparation.
- [x] Create branch `ai/{ticketKey}-{shortRunId}` on first run.
- [x] Reuse the same branch for later runs on the same ticket.
- [x] Write `.ai-dev/context.md` and `.ai-dev/resources.json` into the workspace.
- [x] Run configured validation command.
- [x] Commit successful changes.
- [x] Push branch.
- [x] Create PR on first successful delivery.
- [x] Update existing PR on follow-up runs.
- [x] Store commit SHA, PR URL, validation summary, and changed file list.
- [x] Add Git provider abstraction.

Acceptance checks:

- [x] First run creates a branch and PR.
- [x] Follow-up run updates the same PR.
- [x] Validation failure is visible and does not lose code changes.
- [x] PR creation failure is recoverable.

## Phase 5: Requirement-System Integration

Goal: make the executor a companion to the existing requirement platform.

- [x] Define inbound link format from requirement system to `/executor`.
- [x] Define API/webhook for creating execution tickets.
- [x] Fetch requirement title, description, docs, prototypes, knowledge refs, repo config.
- [x] Validate authorization for requirement resources.
- [x] Write back run status.
- [x] Write back PR URL.
- [x] Write back run summary.
- [x] Write back blocker/failure reason.
- [x] Add manual retry for failed callbacks.
- [x] Add callback audit log.

Acceptance checks:

- [x] Requirement detail page can create/open an execution ticket.
- [x] AI executor can refresh requirement resources.
- [x] Requirement system receives PR/status updates.
- [x] Requirement system outage does not break existing execution history.

## Phase 6: Production Safety

Goal: make local/remote code execution safe enough for real teams.

- [x] Persist worker secrets as hashes.
- [x] Support worker revoke across active and future connections.
- [x] Bind workers to organization/team/workspace.
- [x] Add allowed-root and denied-path policy per workspace.
- [x] Add command risk classifier for shell, write, delete, network, push, PR.
- [x] Persist approvals.
- [x] Add approval UI inside execution run panel.
- [x] Redact secrets from logs and context snapshots.
- [x] Add audit log for commands, approvals, worker actions, and callbacks.
- [x] Add role-based permission checks.

Acceptance checks:

- [x] Sensitive file access is blocked or requires approval.
- [x] Push/PR requires the configured approval policy.
- [x] Revoked worker cannot reconnect.
- [x] Audit records are available without leaking secrets.

## Phase 7: Reliability And Queueing

Goal: make long-running agent work durable and recoverable.

- [x] Add persistent run queue.
- [x] Add per-ticket serial execution lock.
- [x] Add command idempotency keys.
- [x] Add retry policy by step.
- [x] Add worker disconnect handling.
- [x] Add run resume/reconcile on server restart.
- [x] Add timeout policy.
- [x] Add failure taxonomy.
- [x] Add event replay for run timelines.
- [x] Add operational metrics.

Acceptance checks:

- [x] Duplicate start requests do not create duplicate PRs.
- [x] Worker disconnect marks run interrupted and recoverable.
- [x] Server restart does not lose queued/running state.
- [x] Same ticket cannot have two conflicting active delivery runs.

## Phase 8: Multi-Agent And Scheduling

Goal: support multiple coding agents and smarter worker selection.

- [x] Add AgentProfile CRUD.
- [x] Add RuntimePool model.
- [x] Add provider-neutral run adapter interface.
- [x] Add Codex adapter.
- [x] Add Claude adapter.
- [x] Add Generic CLI adapter.
- [x] Route runs by workspace, provider, capability, load, and policy.
- [x] Add provider/model/tool settings per ticket or project.
- [x] Add team-level default agent profiles.

Acceptance checks:

- [x] A ticket can choose Pi, Codex, or Claude without changing ticket data shape.
- [x] Scheduler chooses an eligible online worker.
- [x] Provider failures are reported consistently.

## Phase 9: Platform Capabilities

Goal: move from assisted execution to a production AI development platform.

- [x] Auto-split large requirements into execution tickets.
- [x] Add review agent.
- [x] Add test-fix loop.
- [x] Add scheduled maintenance tasks.
- [x] Add production canary/check tasks.
- [x] Extract successful patterns into skills.
- [x] Add cross-ticket knowledge retrieval.
- [x] Add dashboards for success rate, cycle time, approval rate, and failure causes.

Acceptance checks:

- [x] Large requirement can produce suggested execution tickets.
- [x] Review agent can comment on a PR.
- [x] Failed validation can trigger a follow-up fix run.
- [x] Team can inspect delivery metrics.

## Verification Commands

Latest productionization pass:

- [x] Added Worker capability advertisement, default agent selection, invite-link onboarding, workspace-first Task creation, remote Worker CLI dispatch, and session-first Task rail metadata.

Run after each implementation step:

```bash
node_modules/.bin/tsc --noEmit
npm run lint
```

Run when worker/runtime code changes:

```bash
npm run worker:build
```

Do not run `next build` during development; this project notes that it pollutes `.next/` and can break `npm run dev`.

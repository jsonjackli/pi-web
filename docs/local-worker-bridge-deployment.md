# Local Worker Bridge Deployment Guide

## Deployment Shape

MVP deployment can run the broker in the same Node process as pi-web:

```text
pi-web Next.js process
  - HTTP API
  - Browser SSE
  - BridgeBroker in memory
  - BridgeWebSocketServer mounted on the same HTTP server
```

Production deployment should split the broker when there is more than one web process:

```text
pi-web
  - UI and API

pi-bridge
  - WebSocket worker connections
  - command routing
  - event fanout

Redis
  - online worker registry
  - session route cache
  - event pub/sub

Postgres
  - users
  - paired workers
  - worker secrets metadata
  - session ownership routes
  - audit log
```

## Runtime Modes

- `PI_RUNTIME_MODE=local`: current local in-process behavior.
- `PI_RUNTIME_MODE=remote`: all agent/session commands require an online worker.
- `PI_RUNTIME_MODE=hybrid`: remote route wins when a session is known to belong to a worker; otherwise local runtime handles it. New sessions prefer an online worker and fall back to local.

## Runtime Scripts

Use the macOS wrapper when running web/control-plane and runtime on two Macs:

```bash
bash scripts/pi-macos.sh web
```

Starts pi-web in remote/control-plane mode on the web Mac and prints a worker command with a fresh pairing token.

For the friendlier two-Mac setup, open the Workers panel in pi-web:

1. Confirm `Server URL`.
2. Click `Create setup link`.
3. Copy the generated setup command to the runtime Mac.

The web Mac only issues a short-lived registration link. Runtime-local values such as workspace path and worker name are entered on the runtime Mac:

```bash
bash scripts/pi-macos.sh setup http://<web-mac-ip>:30146/api/workers/runtime-config/<id>
```

On the runtime Mac, you can configure the same values in a local page instead of passing command-line flags:

```bash
bash scripts/pi-macos.sh runtime-ui
```

The runtime setup page owns runtime-local configuration. Add one or more workspaces there; each workspace has a display name, an absolute `cwd`, and an enabled flag. When the worker connects, it registers all enabled workspaces with pi-web. Web users then pick a specific `worker / workspace` from the left project selector before creating a new chat session.

If the runtime Mac has no saved config yet, `bash scripts/pi-macos.sh runtime` opens that local setup page automatically.

Package the standalone runtime for the second Mac:

```bash
npm run worker:pack
```

Copy `dist/pi-worker-runtime-<version>.tar.gz` to the runtime Mac, then:

```bash
tar -xzf pi-worker-runtime-<version>.tar.gz
cd pi-worker-runtime-<version>
./install.sh
```

```bash
bash scripts/pi-macos.sh setup http://<web-mac-ip>:30146/api/workers/runtime-config/<id>
```

Starts the local worker on the runtime Mac using the page-generated registration link. The script prompts for the runtime workspace path and worker name on that Mac, then registers those values back to the web control plane. If no setup link is available, the direct command still works:

```bash
bash scripts/pi-macos.sh runtime http://<web-mac-ip>:30146 --cwd /path/to/runtime/project
```

If no `--token` is provided, it requests a pairing token from the server. After first pairing, it writes a long-lived secret to `.pi-worker-secret` and reuses that secret on the next run.
After the first run, `--server`, `--cwd`, and `--name` are saved in `~/.pi-web-macos-runtime.env`, so the runtime Mac can usually reconnect with:

```bash
bash scripts/pi-macos.sh runtime
```

```bash
bash scripts/pi-macos.sh local
```

Starts pi-web in local runtime mode. The Next.js process owns `AgentSession`, local files, shell, and session files.

The equivalent npm entrypoints are:

- `npm run pi:web`
- `npm run pi:remote`
- `npm run pi:local`
- `npm run pi:mac -- web|runtime|local`

Common options:

- `--port <number>` for `pi:local` and `pi:web`.
- `--host <host>` for `pi:local` and `pi:web`.
- `--public-url <url>` for `pi:web` when auto-detected LAN IP is not the right address.
- `--server <url>` for `pi:remote`.
- `--token <token>` for `pi:remote` when using a token printed by `pi:web`.
- `--cwd <path>` for `pi:remote` to select the local workspace.
- `--workspaces <json>` for `pi:remote` to register multiple local workspaces. The runtime setup page writes this automatically.
- `--name <worker-name>` for `pi:remote`.
- `--secret-file <path>` for `pi:remote`.

## Multi-Workspace Workers

A single runtime Mac can expose multiple project roots:

```json
[
  {
    "workspaceId": "frontend",
    "name": "Frontend",
    "cwd": "/Users/alice/work/company/frontend",
    "enabled": true
  },
  {
    "workspaceId": "api",
    "name": "API",
    "cwd": "/Users/alice/work/company/api",
    "enabled": true
  }
]
```

The worker sends this list in `worker_hello` and heartbeat messages. pi-web stores the list in the bridge registry, shows every enabled workspace in the left project selector, and includes `workerId`, `workspaceId`, and `cwd` when creating a new remote session. Follow-up messages, forks, aborts, SSE reconnects, and session reads use the stored session route so they keep returning to the original worker workspace.

The file explorer for a remote workspace reads through bridge commands (`list_files`, `read_file`, `file_meta`) instead of reading the Web Mac filesystem. This keeps Web-local paths and runtime-local paths separated.

## Company Model Policy

pi-web can centrally force the model shown to users and sent to every new session:

```bash
export PI_COMPANY_MODEL_PROVIDER=deepseek
export PI_COMPANY_MODEL_ID=deepseek-v4-flash
export PI_COMPANY_MODEL_ENFORCED=true
export PI_COMPANY_MODEL_ALLOW_SWITCHING=false
export PI_LLM_PROXY_BASE_URL=https://api.deepseek.com/v1
export PI_LLM_PROXY_API_KEY=<company-deepseek-api-key>
```

With enforcement enabled, `/api/models` returns only the company model, `ChatInput` shows the selector as company-managed, and `set_model` commands are rewritten to the enforced model. If switching is allowed, the Web model list remains visible but the default model still comes from the company policy.

When a worker receives its long-lived secret, it calls `/api/models` and automatically writes a provider entry to its local Pi `models.json` that points the company provider to:

```text
<web-server-url>/api/llm-proxy/v1
```

The worker stores only its bridge secret as the provider apiKey. `/api/llm-proxy/v1/*` validates that worker secret, forwards the OpenAI-compatible request to `PI_LLM_PROXY_BASE_URL`, replaces the request model with `PI_COMPANY_MODEL_ID` when enforcement is enabled, and injects `PI_LLM_PROXY_API_KEY` only on the Web side.

Current boundary: the v1 proxy is OpenAI-compatible. Providers that require a non-OpenAI protocol need either a compatible upstream gateway or a provider-specific proxy adapter.

## Worker Secrets

Pairing flow:

1. Cloud creates a short-lived pairing token.
2. Local worker connects with the pairing token.
3. Broker validates and consumes the pairing token.
4. Broker sends a long-lived worker secret in `worker_ready`.
5. Worker uses the long-lived secret for reconnects.

Production requirements:

- Store only hashed worker secrets.
- Encrypt secret metadata at rest.
- Make revoke immediate for both active sockets and future reconnects.
- Scope workers to a user or organization.

## Session Routing

Authoritative route:

```text
sessionId -> workerId
```

In memory, this lives in `BridgeSessionRouter`.

For production, persist:

- `sessionId`
- `workerId`
- `ownerUserId`
- `cwd`
- `sessionFile`
- `lastSeenAt`

Remote `list_sessions` responses should refresh these routes.

## Audit Log

Minimum audit fields:

- timestamp
- user id
- worker id
- session id
- command name
- command id
- approval id, when present
- allow/deny outcome
- error message, when present

Do not store full prompts, file contents, command output, or secrets by default.

## Resource Limits

Apply limits in the worker and in the broker:

- command timeout
- max queued commands per session
- max active sessions per worker
- max message size
- max reconnect rate
- max worker connections per account

## Horizontal Scaling

If pi-web has multiple instances:

- Worker WebSockets must be sticky to a broker instance, or broker state must move to Redis.
- Browser SSE can subscribe to Redis pub/sub by `sessionId`.
- API commands can publish broker requests through Redis or route to the owning broker instance.

## Upgrade Policy

Every bridge message carries `protocolVersion`.

Production upgrade rules:

- Support at least one previous protocol version during rolling upgrades.
- Show incompatible workers as online but unavailable.
- Include worker app version in worker status.
- Prefer additive protocol changes.

## Open Production Work

- Replace in-memory worker auth store with durable storage.
- Replace in-memory worker registry with shared state.
- Add audit log persistence.
- Add approval persistence.
- Add idempotency keys for mutating commands.
- Add worker binary/package distribution.
- Add operational dashboards for worker health and bridge queue depth.

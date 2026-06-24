#!/usr/bin/env node

import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { getArg } from "./runtime-common.mjs";

const host = getArg("host", "127.0.0.1");
const port = Number(getArg("port", "30246"));
const defaultServerUrl = getArg("server", process.env.PI_WORKER_SERVER ?? "");
const debugWorker = getArg("debug", process.env.PI_WORKER_DEBUG ?? "false") === "true";
const configPath = process.env.PI_MACOS_RUNTIME_CONFIG ?? join(homedir(), ".pi-web-macos-runtime.env");
const defaultSecretFile = join(homedir(), ".pi-worker-secret");

let workerProc = null;
const logs = [];

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? `${host}:${port}`}`);
    if (req.method === "GET" && url.pathname === "/") return sendHtml(res);
    if (req.method === "GET" && url.pathname === "/api/config") return sendJson(res, readRuntimeConfig());
    if (req.method === "GET" && url.pathname === "/api/status") return sendJson(res, getStatus());
    if (req.method === "POST" && url.pathname === "/api/start") return await startWorker(req, res);
    if (req.method === "POST" && url.pathname === "/api/stop") return stopWorker(res);
    sendJson(res, { error: "Not found" }, 404);
  } catch (error) {
    sendJson(res, { error: error instanceof Error ? error.message : String(error) }, 500);
  }
});

server.listen(port, host, () => {
  const url = `http://${host}:${port}`;
  console.log("");
  console.log(`Pi runtime setup page: ${url}`);
  console.log("Configure this runtime Mac in the browser, then click Start runtime.");
  console.log("");
  if (process.platform === "darwin") {
    spawn("open", [url], { stdio: "ignore", detached: true }).unref();
  }
});

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

async function startWorker(req, res) {
  if (workerProc && workerProc.exitCode === null) {
    return sendJson(res, { error: "Worker is already running", status: getStatus() }, 409);
  }

  const body = await readJson(req);
  const setupUrl = stringValue(body.setupUrl);
  let serverUrl = normalizeServerUrl(stringValue(body.serverUrl));
  let token = stringValue(body.token);

  if (setupUrl) {
    const setup = await jsonFetch(setupUrl);
    serverUrl = normalizeServerUrl(setup.serverUrl);
    token = stringValue(setup.token);
  }

  if (!serverUrl) throw new Error("Web server URL is required");
  if (!token) {
    const pairing = await jsonFetch(`${serverUrl}/api/workers/pairing`, {
      method: "POST",
      body: JSON.stringify({ serverUrl }),
    });
    token = stringValue(pairing.token);
  }
  const cwd = expandHome(stringValue(body.cwd) || process.cwd());
  const name = stringValue(body.name) || hostnameFallback();
  const secretFile = expandHome(stringValue(body.secretFile) || defaultSecretFile);
  const workspaces = parseWorkspaces(body.workspaces, cwd);
  const defaultAgent = normalizeAgentType(stringValue(body.defaultAgent) || "pi");
  const agentCapabilities = parseAgentCapabilities(body.agentCapabilities, defaultAgent);
  const noBuild = body.noBuild === true || body.noBuild === "true";
  const debug = body.debug === true || body.debug === "true" || debugWorker;

  writeRuntimeConfig({ serverUrl, cwd, name, workspaces, defaultAgent, agentCapabilities });
  logs.length = 0;
  appendLog(`Starting runtime ${name} for ${serverUrl}`);
  appendLog(`Workspaces: ${workspaces.map((workspace) => `${workspace.name || workspace.workspaceId}:${workspace.cwd}`).join(", ")}`);
  appendLog(`Default agent: ${defaultAgent}`);

  const args = runtimeCommandArgs({ serverUrl, token, cwd, name, secretFile, noBuild, debug, workspaces, defaultAgent, agentCapabilities });
  workerProc = spawn(args.command, args.args, {
    cwd: process.cwd(),
    stdio: ["ignore", "pipe", "pipe"],
    detached: process.platform !== "win32",
    env: {
      ...process.env,
      PI_WORKER_DEFAULT_AGENT: defaultAgent,
      PI_WORKER_AGENT_CAPABILITIES: JSON.stringify(agentCapabilities),
    },
  });
  workerProc.stdout.on("data", (chunk) => appendLog(String(chunk)));
  workerProc.stderr.on("data", (chunk) => appendLog(String(chunk)));
  workerProc.on("exit", (code, signal) => appendLog(`Worker exited: ${signal ?? code ?? 0}`));

  sendJson(res, { ok: true, status: getStatus() });
}

function stopWorker(res) {
  stopWorkerProcess();
  sendJson(res, { ok: true, status: getStatus() });
}

function stopWorkerProcess() {
  if (!workerProc || workerProc.exitCode !== null) return;
  try {
    if (process.platform !== "win32") {
      process.kill(-workerProc.pid, "SIGINT");
    } else {
      workerProc.kill("SIGINT");
    }
  } catch {
    workerProc.kill("SIGINT");
  }
  const pid = workerProc.pid;
  setTimeout(() => {
    if (!workerProc || workerProc.pid !== pid || workerProc.exitCode !== null) return;
    try {
      if (process.platform !== "win32") {
        process.kill(-pid, "SIGKILL");
      } else {
        workerProc.kill("SIGKILL");
      }
    } catch {
      // Process already exited.
    }
  }, 5000).unref?.();
}

function runtimeCommandArgs({ serverUrl, token, cwd, name, secretFile, noBuild, debug, workspaces, defaultAgent, agentCapabilities }) {
  const args = ["--server", serverUrl, "--cwd", cwd, "--name", name, "--secret-file", secretFile];
  if (workspaces?.length) args.push("--workspaces", JSON.stringify(workspaces));
  if (defaultAgent) args.push("--default-agent", defaultAgent);
  if (agentCapabilities?.agents?.length) args.push("--agent-capabilities", JSON.stringify(agentCapabilities));
  if (token) args.push("--token", token);
  if (noBuild) args.push("--no-build", "true");
  if (debug) args.push("--debug", "true");
  if (existsSync(join(process.cwd(), "pi-worker-runtime.sh"))) {
    return { command: "./pi-worker-runtime.sh", args };
  }
  return { command: "npm", args: ["run", "pi:remote", "--", ...args] };
}

function getStatus() {
  return {
    running: Boolean(workerProc && workerProc.exitCode === null),
    exitCode: workerProc?.exitCode ?? null,
    logs: logs.slice(-200),
  };
}

function appendLog(text) {
  for (const line of text.split(/\r?\n/)) {
    if (!line) continue;
    const entry = `[${new Date().toLocaleTimeString()}] ${line}`;
    logs.push(entry);
    process.stdout.write(`${entry}\n`);
  }
  if (logs.length > 500) logs.splice(0, logs.length - 500);
}

function readRuntimeConfig() {
  const config = {
    serverUrl: defaultServerUrl,
    cwd: process.cwd(),
    workspaces: [],
    defaultAgent: "pi",
    agentCapabilities: defaultAgentCapabilities("pi"),
    name: hostnameFallback(),
    secretFile: defaultSecretFile,
    noBuild: false,
    debug: debugWorker,
  };
  if (!existsSync(configPath)) return config;
  const content = readFileSync(configPath);
  for (const line of splitLines(content)) {
    const separator = line.indexOf(61);
    if (separator <= 0) continue;
    const key = line.subarray(0, separator).toString("utf8");
    const raw = line.subarray(separator + 1);
    if (!key || !raw.length) continue;
    const value = unquoteEnvValue(raw);
    if (key === "PI_WORKER_SERVER") config.serverUrl = value;
    if (key === "PI_WORKER_CWD") config.cwd = value;
    if (key === "PI_WORKER_WORKSPACES") {
      try {
        config.workspaces = JSON.parse(value);
      } catch {
        config.workspaces = [];
      }
    }
    if (key === "PI_WORKER_NAME") config.name = value;
    if (key === "PI_WORKER_DEFAULT_AGENT") config.defaultAgent = normalizeAgentType(value);
    if (key === "PI_WORKER_AGENT_CAPABILITIES") {
      try {
        config.agentCapabilities = parseAgentCapabilities(JSON.parse(value), config.defaultAgent);
      } catch {
        config.agentCapabilities = defaultAgentCapabilities(config.defaultAgent);
      }
    }
  }
  config.cwd = sanitizePathValue(config.cwd, process.cwd());
  config.workspaces = config.workspaces
    .map((workspace) => ({ ...workspace, cwd: sanitizePathValue(workspace.cwd, config.cwd) }))
    .filter((workspace) => workspace.cwd);
  if (!config.workspaces.length && config.cwd) {
    config.workspaces = [{ workspaceId: "default", name: "Default", cwd: config.cwd, enabled: true }];
  }
  return config;
}

function writeRuntimeConfig({ serverUrl, cwd, name, workspaces, defaultAgent, agentCapabilities }) {
  mkdirSync(dirname(configPath), { recursive: true });
  writeFileSync(configPath, [
    `PI_WORKER_SERVER=${quoteEnvValue(serverUrl)}`,
    `PI_WORKER_CWD=${quoteEnvValue(cwd)}`,
    `PI_WORKER_WORKSPACES=${quoteEnvValue(JSON.stringify(workspaces))}`,
    `PI_WORKER_NAME=${quoteEnvValue(name)}`,
    `PI_WORKER_DEFAULT_AGENT=${quoteEnvValue(defaultAgent)}`,
    `PI_WORKER_AGENT_CAPABILITIES=${quoteEnvValue(JSON.stringify(agentCapabilities))}`,
    "",
  ].join("\n"), "utf8");
}

function sendHtml(res) {
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  res.end(`<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Pi Runtime Setup</title>
  <style>
    :root { color-scheme: light dark; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
    body { margin: 0; background: #f6f7f8; color: #171717; }
    main { max-width: 780px; margin: 0 auto; padding: 28px 18px 40px; }
    h1 { font-size: 22px; margin: 0 0 4px; }
    p { margin: 0 0 18px; color: #666; font-size: 13px; }
    section { background: #fff; border: 1px solid #ddd; border-radius: 8px; padding: 16px; margin-top: 14px; }
    label { display: grid; gap: 5px; margin-bottom: 12px; font-size: 11px; font-weight: 700; text-transform: uppercase; color: #666; }
    input, select { height: 34px; border: 1px solid #ccc; border-radius: 6px; padding: 0 9px; font: 13px ui-monospace, SFMono-Regular, Menlo, monospace; }
    .row { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
    .actions { display: flex; gap: 8px; align-items: center; margin-top: 8px; }
    .workspace { display: grid; grid-template-columns: 1fr 1.4fr auto; gap: 8px; align-items: end; margin-bottom: 8px; }
    .agents { border: 1px solid #e5e5e5; border-radius: 8px; padding: 12px; margin: 12px 0; display: grid; gap: 8px; }
    .agents label { margin-bottom: 0; text-transform: none; font-size: 12px; }
    .agents input[type="checkbox"] { height: auto; margin-right: 8px; }
    button { height: 34px; border: 1px solid #222; border-radius: 6px; padding: 0 12px; background: #171717; color: #fff; cursor: pointer; }
    button.secondary { background: #fff; color: #171717; border-color: #ccc; }
    pre { min-height: 180px; max-height: 320px; overflow: auto; background: #111; color: #e8e8e8; border-radius: 6px; padding: 12px; font-size: 12px; line-height: 1.45; }
    .status { font-size: 13px; color: #555; }
    @media (prefers-color-scheme: dark) {
      body { background: #151515; color: #eee; }
      section { background: #1d1d1d; border-color: #333; }
      p, label, .status { color: #aaa; }
      input, select { background: #151515; border-color: #444; color: #eee; }
      .agents { border-color: #333; }
      button.secondary { background: #1d1d1d; color: #eee; border-color: #444; }
    }
    @media (max-width: 640px) { .row { grid-template-columns: 1fr; } }
    @media (max-width: 640px) { .workspace { grid-template-columns: 1fr; } }
  </style>
</head>
<body>
<main>
  <h1>Pi Runtime Setup</h1>
  <p>Configure this Mac as a worker. Paste a setup link from pi-web, or manually enter the Web control-plane URL.</p>
  <section>
    <label>Setup link from pi-web Workers
      <input id="setupUrl" placeholder="http://web-mac:30146/api/workers/runtime-config/..." />
    </label>
    <label>Web server URL
      <input id="serverUrl" placeholder="Leave blank unless you know the Web control-plane URL" />
    </label>
    <div class="row">
      <label>Runtime workspace path
        <input id="cwd" placeholder="~/Documents/my-project" />
      </label>
      <label>Worker name
        <input id="name" placeholder="RuntimeMac" />
      </label>
    </div>
    <label>Workspaces
      <div id="workspaces"></div>
    </label>
    <button id="addWorkspace" class="secondary" type="button">Add workspace</button>
    <div class="agents">
      <label>Default Agent
        <select id="defaultAgent">
          <option value="pi">Pi</option>
          <option value="codex">Codex</option>
          <option value="claude">Claude</option>
          <option value="gemini">Gemini</option>
          <option value="generic-cli">Generic CLI</option>
        </select>
      </label>
      <label><input id="agent-codex" type="checkbox" /> Codex available on this Mac</label>
      <label><input id="agent-claude" type="checkbox" /> Claude available on this Mac</label>
      <label><input id="agent-gemini" type="checkbox" /> Gemini available on this Mac</label>
      <label><input id="agent-generic-cli" type="checkbox" /> Generic CLI available</label>
    </div>
    <label>Secret file
      <input id="secretFile" />
    </label>
    <div class="actions">
      <button id="start">Start runtime</button>
      <button id="stop" class="secondary">Stop</button>
      <span id="state" class="status">Loading...</span>
    </div>
  </section>
  <section>
    <pre id="logs"></pre>
  </section>
</main>
<script>
const fields = ["setupUrl", "serverUrl", "cwd", "name", "secretFile"];
const agentTypes = ["codex", "claude", "gemini", "generic-cli"];
const $ = (id) => document.getElementById(id);
let workspaces = [];
async function init() {
  const cfg = await fetch("/api/config").then((r) => r.json());
  $("serverUrl").value = cfg.serverUrl || "";
  $("cwd").value = cfg.cwd || "";
  $("name").value = cfg.name || "";
  $("secretFile").value = cfg.secretFile || "";
  $("defaultAgent").value = cfg.defaultAgent || "pi";
  const agents = cfg.agentCapabilities?.agents || [];
  for (const type of agentTypes) {
    $("agent-" + type).checked = Boolean(agents.find((agent) => agent.type === type)?.available);
  }
  workspaces = cfg.workspaces && cfg.workspaces.length ? cfg.workspaces : [{ workspaceId: "default", name: "Default", cwd: cfg.cwd || "", enabled: true }];
  renderWorkspaces();
  await refresh();
}
function renderWorkspaces() {
  $("workspaces").innerHTML = "";
  workspaces.forEach((workspace, index) => {
    const row = document.createElement("div");
    row.className = "workspace";
    row.innerHTML = \`
      <label>Name <input data-field="name" data-index="\${index}" value="\${escapeHtml(workspace.name || "")}" /></label>
      <label>Path <input data-field="cwd" data-index="\${index}" value="\${escapeHtml(workspace.cwd || "")}" /></label>
      <button class="secondary" data-remove="\${index}" type="button">Remove</button>
    \`;
    $("workspaces").appendChild(row);
  });
  $("workspaces").querySelectorAll("input").forEach((input) => {
    input.oninput = () => {
      const index = Number(input.dataset.index);
      workspaces[index][input.dataset.field] = input.value;
    };
  });
  $("workspaces").querySelectorAll("button[data-remove]").forEach((button) => {
    button.onclick = () => {
      workspaces.splice(Number(button.dataset.remove), 1);
      renderWorkspaces();
    };
  });
}
function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
}
$("addWorkspace").onclick = () => {
  workspaces.push({ workspaceId: "workspace-" + (workspaces.length + 1), name: "Workspace " + (workspaces.length + 1), cwd: $("cwd").value || "", enabled: true });
  renderWorkspaces();
};
async function refresh() {
  const status = await fetch("/api/status").then((r) => r.json());
  $("state").textContent = status.running ? "Running" : "Stopped";
  $("logs").textContent = (status.logs || []).join("\\n");
  $("logs").scrollTop = $("logs").scrollHeight;
}
$("start").onclick = async () => {
  try {
    $("state").textContent = "Starting...";
    const body = Object.fromEntries(fields.map((id) => [id, $(id).value.trim()]));
    body.workspaces = workspaces
      .map((workspace, index) => ({ workspaceId: workspace.workspaceId || "workspace-" + (index + 1), name: workspace.name || "Workspace " + (index + 1), cwd: workspace.cwd, enabled: true }))
      .filter((workspace) => workspace.cwd);
    body.defaultAgent = $("defaultAgent").value;
    body.agentCapabilities = {
      agents: [
        { type: "pi", label: "Pi", available: true, configured: true },
        ...agentTypes.map((type) => ({ type, label: type === "generic-cli" ? "Generic CLI" : type.charAt(0).toUpperCase() + type.slice(1), available: $("agent-" + type).checked, configured: $("agent-" + type).checked })),
      ],
    };
    const res = await fetch("/api/start", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Failed to start runtime");
    await refresh();
  } catch (error) {
    $("state").textContent = "Start failed";
    alert(error instanceof Error ? error.message : String(error));
  }
};
$("stop").onclick = async () => {
  await fetch("/api/stop", { method: "POST" });
  await refresh();
};
init();
setInterval(refresh, 2000);
</script>
</body>
</html>`);
}

function sendJson(res, data, status = 200) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(data));
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (chunk) => { body += chunk; });
    req.on("end", () => {
      try { resolve(body ? JSON.parse(body) : {}); }
      catch (error) { reject(error); }
    });
    req.on("error", reject);
  });
}

async function jsonFetch(url, options) {
  const res = await fetch(url, {
    headers: { "Content-Type": "application/json", ...(options?.headers ?? {}) },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `${url} returned HTTP ${res.status}`);
  return data;
}

function stringValue(value) {
  return typeof value === "string" ? value.trim() : "";
}

function parseWorkspaces(value, fallbackCwd) {
  const raw = Array.isArray(value) ? value : [];
  const workspaces = raw
    .map((workspace, index) => ({
      workspaceId: stringValue(workspace?.workspaceId) || `workspace-${index + 1}`,
      name: stringValue(workspace?.name) || `Workspace ${index + 1}`,
      cwd: expandHome(stringValue(workspace?.cwd)),
      enabled: workspace?.enabled !== false,
    }))
    .filter((workspace) => workspace.cwd);
  return workspaces.length ? workspaces : [{ workspaceId: "default", name: "Default", cwd: fallbackCwd, enabled: true }];
}

function parseAgentCapabilities(value, defaultAgent) {
  const source = Array.isArray(value?.agents) ? value.agents : Array.isArray(value) ? value : defaultAgentCapabilities(defaultAgent).agents;
  const byType = new Map();
  for (const agent of source) {
    const type = normalizeAgentType(agent?.type);
    byType.set(type, {
      type,
      label: agentLabel(type),
      available: type === "pi" ? true : Boolean(agent?.available),
      configured: type === "pi" ? true : Boolean(agent?.configured ?? agent?.available),
      reason: agent?.reason,
    });
  }
  if (!byType.has("pi")) byType.set("pi", { type: "pi", label: "Pi", available: true, configured: true });
  return { agents: ["pi", "codex", "claude", "gemini", "generic-cli"].map((type) => byType.get(type) || unavailableAgent(type)) };
}

function defaultAgentCapabilities(defaultAgent) {
  return parseAgentCapabilities([
    { type: "pi", available: true, configured: true },
    { type: "codex", available: defaultAgent === "codex", configured: defaultAgent === "codex" },
    { type: "claude", available: defaultAgent === "claude", configured: defaultAgent === "claude" },
    { type: "gemini", available: defaultAgent === "gemini", configured: defaultAgent === "gemini" },
    { type: "generic-cli", available: defaultAgent === "generic-cli", configured: defaultAgent === "generic-cli" },
  ], "pi");
}

function unavailableAgent(type) {
  return { type, label: agentLabel(type), available: false, configured: false, reason: "Not configured" };
}

function normalizeAgentType(value) {
  return ["pi", "codex", "claude", "gemini", "generic-cli"].includes(value) ? value : "pi";
}

function agentLabel(type) {
  return type === "generic-cli" ? "Generic CLI" : type.charAt(0).toUpperCase() + type.slice(1);
}

function normalizeServerUrl(value) {
  if (!value) return "";
  const url = new URL(value);
  url.pathname = "";
  url.search = "";
  url.hash = "";
  return url.toString().replace(/\/$/, "");
}

function expandHome(value) {
  if (value === "~") return homedir();
  if (value.startsWith("~/")) return join(homedir(), value.slice(2));
  return value;
}

function quoteEnvValue(value) {
  return `'${String(value).replace(/'/g, "'\\''")}'`;
}

function splitLines(buffer) {
  const lines = [];
  let start = 0;
  for (let index = 0; index < buffer.length; index++) {
    if (buffer[index] !== 10) continue;
    const end = index > start && buffer[index - 1] === 13 ? index - 1 : index;
    lines.push(buffer.subarray(start, end));
    start = index + 1;
  }
  if (start < buffer.length) lines.push(buffer.subarray(start));
  return lines;
}

function unquoteEnvValue(value) {
  if (value[0] === 36 && value[1] === 39 && value[value.length - 1] === 39) {
    return decodeAnsiCString(value.subarray(2, -1));
  }
  if (value[0] === 39 && value[value.length - 1] === 39) {
    return value.subarray(1, -1).toString("utf8").replace(/'\\''/g, "'");
  }
  return value.toString("utf8").replace(/\\ /g, " ");
}

function decodeAnsiCString(value) {
  const bytes = [];
  for (let index = 0; index < value.length; index++) {
    if (value[index] !== 92) {
      bytes.push(value[index]);
      continue;
    }

    const first = value[index + 1];
    if (first >= 48 && first <= 55) {
      let octal = "";
      for (let offset = 1; offset <= 3; offset++) {
        const next = value[index + offset];
        if (next < 48 || next > 55) break;
        octal += String.fromCharCode(next);
      }
      bytes.push(Number.parseInt(octal, 8));
      index += octal.length;
      continue;
    }

    index++;
    if (first === 110) bytes.push(10);
    else if (first === 114) bytes.push(13);
    else if (first === 116) bytes.push(9);
    else if (first !== undefined) bytes.push(first);
  }
  return Buffer.from(bytes).toString("utf8");
}

function sanitizePathValue(value, fallback) {
  if (!value || value.includes("\uFFFD")) return fallback;
  return value;
}

function hostnameFallback() {
  return process.env.HOSTNAME || "MacRuntimeWorker";
}

function shutdown() {
  stopWorkerProcess();
  server.close(() => process.exit(0));
}

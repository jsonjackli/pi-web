#!/usr/bin/env node

import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { getArg } from "./runtime-common.mjs";

const host = getArg("host", "127.0.0.1");
const port = Number(getArg("port", "30246"));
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
    if (req.method === "POST" && url.pathname === "/api/start") return startWorker(req, res);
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
  const noBuild = body.noBuild !== false;

  writeRuntimeConfig({ serverUrl, cwd, name, workspaces });
  logs.length = 0;
  appendLog(`Starting runtime ${name} for ${serverUrl}`);
  appendLog(`Workspaces: ${workspaces.map((workspace) => `${workspace.name || workspace.workspaceId}:${workspace.cwd}`).join(", ")}`);

  const args = runtimeCommandArgs({ serverUrl, token, cwd, name, secretFile, noBuild, workspaces });
  workerProc = spawn(args.command, args.args, {
    cwd: process.cwd(),
    stdio: ["ignore", "pipe", "pipe"],
    env: process.env,
  });
  workerProc.stdout.on("data", (chunk) => appendLog(String(chunk)));
  workerProc.stderr.on("data", (chunk) => appendLog(String(chunk)));
  workerProc.on("exit", (code, signal) => appendLog(`Worker exited: ${signal ?? code ?? 0}`));

  sendJson(res, { ok: true, status: getStatus() });
}

function stopWorker(res) {
  if (workerProc && workerProc.exitCode === null) {
    workerProc.kill("SIGINT");
  }
  sendJson(res, { ok: true, status: getStatus() });
}

function runtimeCommandArgs({ serverUrl, token, cwd, name, secretFile, noBuild, workspaces }) {
  const args = ["--server", serverUrl, "--cwd", cwd, "--name", name, "--secret-file", secretFile];
  if (workspaces?.length) args.push("--workspaces", JSON.stringify(workspaces));
  if (token) args.push("--token", token);
  if (noBuild) args.push("--no-build", "true");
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
    logs.push(`[${new Date().toLocaleTimeString()}] ${line}`);
  }
  if (logs.length > 500) logs.splice(0, logs.length - 500);
}

function readRuntimeConfig() {
  const config = {
    serverUrl: "http://127.0.0.1:30146",
    cwd: process.cwd(),
    workspaces: [],
    name: hostnameFallback(),
    secretFile: defaultSecretFile,
    noBuild: true,
  };
  if (!existsSync(configPath)) return config;
  const content = readFileSync(configPath, "utf8");
  for (const line of content.split(/\r?\n/)) {
    const [key, ...rest] = line.split("=");
    const raw = rest.join("=");
    if (!key || !raw) continue;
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
  }
  if (!config.workspaces.length && config.cwd) {
    config.workspaces = [{ workspaceId: "default", name: "Default", cwd: config.cwd, enabled: true }];
  }
  return config;
}

function writeRuntimeConfig({ serverUrl, cwd, name, workspaces }) {
  mkdirSync(dirname(configPath), { recursive: true });
  writeFileSync(configPath, [
    `PI_WORKER_SERVER=${quoteEnvValue(serverUrl)}`,
    `PI_WORKER_CWD=${quoteEnvValue(cwd)}`,
    `PI_WORKER_WORKSPACES=${quoteEnvValue(JSON.stringify(workspaces))}`,
    `PI_WORKER_NAME=${quoteEnvValue(name)}`,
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
    input { height: 34px; border: 1px solid #ccc; border-radius: 6px; padding: 0 9px; font: 13px ui-monospace, SFMono-Regular, Menlo, monospace; }
    .row { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
    .actions { display: flex; gap: 8px; align-items: center; margin-top: 8px; }
    .workspace { display: grid; grid-template-columns: 1fr 1.4fr auto; gap: 8px; align-items: end; margin-bottom: 8px; }
    button { height: 34px; border: 1px solid #222; border-radius: 6px; padding: 0 12px; background: #171717; color: #fff; cursor: pointer; }
    button.secondary { background: #fff; color: #171717; border-color: #ccc; }
    pre { min-height: 180px; max-height: 320px; overflow: auto; background: #111; color: #e8e8e8; border-radius: 6px; padding: 12px; font-size: 12px; line-height: 1.45; }
    .status { font-size: 13px; color: #555; }
    @media (prefers-color-scheme: dark) {
      body { background: #151515; color: #eee; }
      section { background: #1d1d1d; border-color: #333; }
      p, label, .status { color: #aaa; }
      input { background: #151515; border-color: #444; color: #eee; }
      button.secondary { background: #1d1d1d; color: #eee; border-color: #444; }
    }
    @media (max-width: 640px) { .row { grid-template-columns: 1fr; } }
    @media (max-width: 640px) { .workspace { grid-template-columns: 1fr; } }
  </style>
</head>
<body>
<main>
  <h1>Pi Runtime Setup</h1>
  <p>Configure this Mac as a local runtime and register it with your pi-web control plane.</p>
  <section>
    <label>Setup link from pi-web Workers
      <input id="setupUrl" placeholder="http://web-mac:30146/api/workers/runtime-config/..." />
    </label>
    <label>Web server URL
      <input id="serverUrl" placeholder="http://web-mac:30146" />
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
const $ = (id) => document.getElementById(id);
let workspaces = [];
async function init() {
  const cfg = await fetch("/api/config").then((r) => r.json());
  $("serverUrl").value = cfg.serverUrl || "";
  $("cwd").value = cfg.cwd || "";
  $("name").value = cfg.name || "";
  $("secretFile").value = cfg.secretFile || "";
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
  $("state").textContent = "Starting...";
  const body = Object.fromEntries(fields.map((id) => [id, $(id).value.trim()]));
  body.workspaces = workspaces
    .map((workspace, index) => ({ workspaceId: workspace.workspaceId || "workspace-" + (index + 1), name: workspace.name || "Workspace " + (index + 1), cwd: workspace.cwd, enabled: true }))
    .filter((workspace) => workspace.cwd);
  const res = await fetch("/api/start", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json();
  if (!res.ok) alert(data.error || "Failed to start runtime");
  await refresh();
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

function unquoteEnvValue(value) {
  if (value.startsWith("'") && value.endsWith("'")) {
    return value.slice(1, -1).replace(/'\\''/g, "'");
  }
  return value.replace(/\\ /g, " ");
}

function hostnameFallback() {
  return process.env.HOSTNAME || "MacRuntimeWorker";
}

function shutdown() {
  if (workerProc && workerProc.exitCode === null) workerProc.kill("SIGINT");
  server.close(() => process.exit(0));
}

#!/usr/bin/env node

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { getArg, jsonFetch, runCommand, spawnManaged, waitForHttp } from "./runtime-common.mjs";

const server = getArg("server", process.env.PI_WORKER_SERVER ?? "http://127.0.0.1:30146").replace(/\/+$/, "");
const name = getArg("name", process.env.PI_WORKER_NAME ?? "PiLocalWorker");
const cwd = expandHome(getArg("cwd", process.env.PI_WORKER_CWD ?? process.cwd()));
const workspaces = getArg("workspaces", process.env.PI_WORKER_WORKSPACES);
const defaultAgent = getArg("default-agent", process.env.PI_WORKER_DEFAULT_AGENT);
const agentCapabilities = getArg("agent-capabilities", process.env.PI_WORKER_AGENT_CAPABILITIES);
const secretFile = getArg("secret-file", process.env.PI_WORKER_SECRET_FILE ?? join(process.cwd(), ".pi-worker-secret"));
const workerAgentDir = expandHome(getArg("agent-dir", process.env.PI_WORKER_AGENT_DIR ?? join(homedir(), ".pi-web", "runtime-agent")));
const workerSessionDir = expandHome(getArg(
  "session-dir",
  process.env.PI_WORKER_SESSION_DIR ?? process.env.PI_CODING_AGENT_SESSION_DIR ?? join(homedir(), ".pi", "agent", "sessions"),
));
const noBuild = getArg("no-build", process.env.PI_WORKER_NO_BUILD ?? "false") === "true";
const debug = getArg("debug", process.env.PI_WORKER_DEBUG ?? "false") === "true";
const explicitToken = getArg("token", process.env.PI_WORKER_TOKEN);
let token = explicitToken;

try {
  await waitForHttp(`${server}/api/models`, 30_000);

  if (!token) {
    try {
      const pairing = await jsonFetch(`${server}/api/workers/pairing`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ serverUrl: server }),
      });
      token = pairing.token;
    } catch (error) {
      if (!existsSync(secretFile)) throw error;
      token = readFileSync(secretFile, "utf8").trim();
    }
  }

  if (!noBuild) await runCommand("npm", ["run", "worker:build"]);

  console.log("");
  console.log(`Starting local worker "${name}" for ${server}`);
  console.log(`Worker cwd: ${cwd}`);
  if (workspaces) console.log(`Worker workspaces: ${workspaces}`);
  if (defaultAgent) console.log(`Worker default agent: ${defaultAgent}`);
  if (agentCapabilities) console.log(`Worker agent capabilities: ${agentCapabilities}`);
  console.log(`Worker agent dir: ${workerAgentDir}`);
  console.log(`Worker session dir: ${workerSessionDir}`);
  console.log(`Secret file: ${secretFile}`);
  console.log("");

  spawnManaged("worker", process.execPath, [
    "bin/pi-worker.js",
    "--server", server,
    "--token", token,
    "--name", name,
    "--cwd", cwd,
    ...(workspaces ? ["--workspaces", workspaces] : []),
    ...(defaultAgent ? ["--default-agent", defaultAgent] : []),
    ...(agentCapabilities ? ["--agent-capabilities", agentCapabilities] : []),
    ...(debug ? ["--debug", "true"] : []),
    "--secret-file", secretFile,
  ], {
    env: {
      PI_CODING_AGENT_DIR: workerAgentDir,
      PI_CODING_AGENT_SESSION_DIR: workerSessionDir,
    },
  });
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}

function expandHome(value) {
  if (value === "~") return homedir();
  if (value.startsWith("~/")) return join(homedir(), value.slice(2));
  return value;
}

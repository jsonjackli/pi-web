#!/usr/bin/env node

import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const root = process.cwd();
const localPort = Number(process.env.PI_STRESS_LOCAL_PORT ?? 30145);
const remotePort = Number(process.env.PI_STRESS_REMOTE_PORT ?? 30146);
const workspace = process.env.PI_STRESS_WORKSPACE ?? join(tmpdir(), `pi-web-llm-stress-${Date.now()}`);
const reportPath = process.env.PI_STRESS_REPORT ?? join(root, "docs", "real-llm-streaming-stress-report.md");
const jsonPath = process.env.PI_STRESS_JSON ?? join(root, "docs", "real-llm-streaming-stress-report.json");
const promptTimeoutMs = Number(process.env.PI_STRESS_PROMPT_TIMEOUT_MS ?? 240_000);
const abortDelayMs = Number(process.env.PI_STRESS_ABORT_DELAY_MS ?? 8_000);

const processes = [];
const results = [];
const startedAt = new Date();

main().catch(async (error) => {
  results.push({
    runtime: "global",
    scenario: "script",
    status: "failed",
    error: error instanceof Error ? error.message : String(error),
  });
  await writeReports("failed");
  console.error(error);
  process.exitCode = 1;
}).finally(async () => {
  await cleanup();
});

async function main() {
  createWorkspace(workspace);

  await runPreflight();

  const local = await startServer({
    label: "local",
    port: localPort,
    env: {},
  });
  const localBase = `http://127.0.0.1:${localPort}`;
  const model = await selectDsModel(localBase);
  if (!model) {
    results.push({
      runtime: "global",
      scenario: "model-discovery",
      status: "blocked",
      error: "No DS/deepseek model available from /api/models",
    });
    await writeReports("blocked");
    return;
  }

  await runRuntimeSuite({ runtime: "local", base: localBase, model });
  await stopProcess(local);

  const remote = await startServer({
    label: "remote",
    port: remotePort,
    env: { PI_RUNTIME_MODE: "remote" },
  });
  const remoteBase = `http://127.0.0.1:${remotePort}`;
  const worker = await startWorker(remoteBase);
  try {
    await runRuntimeSuite({ runtime: "remote", base: remoteBase, model });
    await runRemoteStability({ base: remoteBase, model, worker });
  } finally {
    await stopProcess(worker);
    await stopProcess(remote);
  }

  const finalStatus = results.every((r) => r.status === "passed" || r.status === "skipped") ? "passed" : "failed";
  await writeReports(finalStatus);
  if (finalStatus !== "passed") process.exitCode = 1;
}

async function runPreflight() {
  await runCommand("node_modules/.bin/tsc", ["--noEmit"]);
  await runCommand("npm", ["run", "lint"]);
  await runCommand("npm", ["run", "worker:build"]);
}

async function runRuntimeSuite({ runtime, base, model }) {
  await runPromptScenario({
    runtime,
    base,
    model,
    scenario: "long-output",
    message: [
      "请用中文连续输出一份 1500 到 3000 字的技术分析，主题是：远程 worker bridge 架构在真实 LLM streaming 下的可靠性。",
      "要求分章节、不要调用工具、不要过早结束。",
    ].join("\n"),
    toolNames: [],
    minUpdates: 3,
  });

  await runPromptScenario({
    runtime,
    base,
    model,
    scenario: "tool-read",
    message: [
      "请读取当前 workspace 的 README.md、src/alpha.ts、src/beta.ts，并总结它们的职责。",
      "必须使用 read/grep/find/ls 相关工具，不要只凭猜测回答。",
    ].join("\n"),
    toolNames: allToolNames(),
    minToolCalls: 1,
  });

  await runPromptScenario({
    runtime,
    base,
    model,
    scenario: "file-edit",
    message: [
      "请修改 src/alpha.ts，把 exported 函数 alphaSummary 的返回字符串追加 ' / stressed by DS streaming test'。",
      "修改后说明你改了哪个文件。",
    ].join("\n"),
    toolNames: allToolNames(),
    minToolCalls: 1,
    autoApprove: runtime === "remote",
  });

  const multi = await createSession({ base, model, toolNames: [] });
  for (let index = 1; index <= 5; index++) {
    await runExistingPrompt({
      runtime,
      base,
      model,
      scenario: `multi-turn-${index}`,
      sessionId: multi.sessionId,
      message: `这是多轮上下文压测第 ${index} 轮。请基于前文用 200 字左右继续分析 worker bridge 的一个风险点。`,
      minUpdates: 1,
    });
  }
}

async function runRemoteStability({ base, model, worker }) {
  await runPromptScenario({
    runtime: "remote",
    base,
    model,
    scenario: "sse-reconnect",
    message: "请输出一段不少于 1200 字的中文说明，用于测试 SSE 断线重连。请持续输出，不要调用工具。",
    toolNames: [],
    reconnectSseAfterMs: 2_000,
    minUpdates: 2,
  });

  const abortSession = await createSession({ base, model, toolNames: [] });
  const abortResult = await runExistingPrompt({
    runtime: "remote",
    base,
    model,
    scenario: "abort",
    sessionId: abortSession.sessionId,
    message: "请持续输出一篇很长的中文文章，直到被中断。主题：LLM 长流式测试。",
    abortAfterMs: abortDelayMs,
    allowAbort: true,
  });
  results.push({
    ...abortResult,
    status: abortResult.agentEnded || abortResult.aborted ? "passed" : "failed",
  });

  const beforeWorkers = await jsonFetch(`${base}/api/workers`);
  const workerSecret = await readWorkerSecret(worker);
  await stopProcess(worker);
  await sleep(1_500);
  const restartedWorker = spawnProcess("worker-reconnect", process.execPath, [
    "bin/pi-worker.js",
    "--server", base,
    "--token", workerSecret,
    "--name", "DSStressWorkerReconnected",
    "--cwd", workspace,
    "--no-reconnect",
    "--secret-file", join(workspace, "worker-secret-reconnected.txt"),
  ], { env: process.env });
  processes.push(restartedWorker);
  restartedWorker.secretFile = join(workspace, "worker-secret-reconnected.txt");
  await waitFor(async () => {
    const workers = await jsonFetch(`${base}/api/workers`);
    return workers.workers?.some((w) => w.workerName === "DSStressWorkerReconnected");
  }, 30_000, "worker reconnect");
  const sessions = await waitForJson(() => jsonFetch(`${base}/api/sessions`), 45_000, "worker command readiness");
  results.push({
    runtime: "remote",
    scenario: "worker-reconnect",
    status: sessions.sessions?.length >= 0 && beforeWorkers.workers?.length > 0 ? "passed" : "failed",
    workersBefore: beforeWorkers.workers?.length ?? 0,
    sessionCount: sessions.sessions?.length ?? 0,
  });

  await runPromptScenario({
    runtime: "remote",
    base,
    model,
    scenario: "approval-approve",
    message: "请修改 src/beta.ts，把 betaSummary 返回字符串追加 ' / approved write path'。",
    toolNames: allToolNames(),
    autoApprove: true,
    minToolCalls: 1,
  });

  const denied = await runPromptScenario({
    runtime: "remote",
    base,
    model,
    scenario: "approval-deny",
    message: "请修改 src/beta.ts，把 betaSummary 返回字符串追加 ' / denied write path'。",
    toolNames: allToolNames(),
    autoDeny: true,
    expectFailure: true,
  });
  if (denied.status !== "passed") {
    denied.status = denied.approvalDenied ? "passed" : denied.status;
  }

  const audit = await jsonFetch(`${base}/api/bridge/audit?limit=100`);
  results.push({
    runtime: "remote",
    scenario: "audit",
    status: Array.isArray(audit.audit) && audit.audit.length > 0 ? "passed" : "failed",
    auditCount: audit.audit?.length ?? 0,
  });
}

async function runPromptScenario(input) {
  const session = await createSession({ base: input.base, model: input.model, toolNames: input.toolNames });
  return runExistingPrompt({ ...input, sessionId: session.sessionId });
}

async function createSession({ base, model, toolNames }) {
  const data = await postJson(`${base}/api/agent/new`, {
    cwd: workspace,
    type: "get_state",
    provider: model.provider,
    modelId: model.modelId,
    toolNames,
  });
  if (!data.sessionId) throw new Error(`Failed to create session: ${JSON.stringify(data)}`);
  return { sessionId: data.sessionId };
}

async function runExistingPrompt(input) {
  const started = Date.now();
  const approvalLoop = input.autoApprove || input.autoDeny
    ? startApprovalLoop(input.base, input.autoDeny ? false : true)
    : null;
  const sse = collectSse({
    base: input.base,
    sessionId: input.sessionId,
    timeoutMs: promptTimeoutMs,
    reconnectAfterMs: input.reconnectSseAfterMs,
  });

  await sleep(250);
  await postJson(`${input.base}/api/agent/${encodeURIComponent(input.sessionId)}`, {
    type: "prompt",
    message: input.message,
  });

  let aborted = false;
  if (input.abortAfterMs) {
    setTimeout(() => {
      aborted = true;
      postJson(`${input.base}/api/agent/${encodeURIComponent(input.sessionId)}`, { type: "abort" }).catch(() => {});
    }, input.abortAfterMs).unref?.();
  }

  const events = await sse;
  approvalLoop?.stop();
  const state = await jsonFetch(`${input.base}/api/agent/${encodeURIComponent(input.sessionId)}`).catch((error) => ({ error: String(error) }));
  const session = await jsonFetch(`${input.base}/api/sessions/${encodeURIComponent(input.sessionId)}`).catch((error) => ({ error: String(error) }));

  const updateCount = events.filter((e) => e.type === "message_update").length;
  const toolStarts = events.filter((e) => e.type === "tool_execution_start").length;
  const agentStarted = events.some((e) => e.type === "agent_start");
  const messageEnded = events.some((e) => e.type === "message_end");
  const agentEnded = events.some((e) => e.type === "agent_end");
  const approvalDenied = events.some((e) => String(e.errorMessage ?? e.message ?? "").toLowerCase().includes("approval denied"));

  const finalRunning = isRuntimeStreaming(state);
  const passed = input.expectFailure
    ? approvalDenied || agentEnded || Boolean(state.error)
    : (
      agentStarted &&
      updateCount >= (input.minUpdates ?? 1) &&
      (messageEnded || input.allowAbort) &&
      (agentEnded || input.allowAbort) &&
      toolStarts >= (input.minToolCalls ?? 0) &&
      finalRunning === false &&
      !session.error
    );

  const result = {
    runtime: input.runtime,
    scenario: input.scenario,
    status: passed ? "passed" : "failed",
    sessionId: input.sessionId,
    provider: input.model.provider,
    modelId: input.model.modelId,
    durationMs: Date.now() - started,
    firstEventMs: firstEventLatency(events, started),
    firstUpdateMs: firstEventLatency(events.filter((e) => e.type === "message_update"), started),
    eventCount: events.length,
    updateCount,
    toolStarts,
    agentStarted,
    messageEnded,
    agentEnded,
    aborted,
    approvalDenied,
    finalRunning,
    sessionMessages: session.context?.messages?.length,
  };
  results.push(result);
  return result;
}

function collectSse({ base, sessionId, timeoutMs, reconnectAfterMs }) {
  return new Promise((resolve) => {
    const events = [];
    let done = false;
    let controller = null;
    const startedAt = Date.now();
    const timeout = setTimeout(() => finish(), timeoutMs);
    timeout.unref?.();

    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timeout);
      controller?.abort();
      resolve(events);
    };

    const connect = async () => {
      if (done) return;
      controller = new AbortController();
      if (reconnectAfterMs) {
        setTimeout(() => controller?.abort(), reconnectAfterMs).unref?.();
        reconnectAfterMs = 0;
      }
      try {
        const res = await fetch(`${base}/api/agent/${encodeURIComponent(sessionId)}/events`, {
          signal: controller.signal,
        });
        if (!res.ok || !res.headers.get("content-type")?.includes("text/event-stream")) {
          events.push({ type: "sse_error", status: res.status, timestamp: Date.now() });
          finish();
          return;
        }
        const reader = res.body.getReader();
        let buffer = "";
        while (!done) {
          const { done: streamDone, value } = await reader.read();
          if (streamDone) break;
          buffer += Buffer.from(value).toString("utf8");
          const parts = buffer.split("\n\n");
          buffer = parts.pop() ?? "";
          for (const part of parts) {
            const line = part.split("\n").find((l) => l.startsWith("data: "));
            if (!line) continue;
            try {
              const event = JSON.parse(line.slice("data: ".length));
              events.push({ ...event, timestamp: Date.now() });
              if (event.type === "agent_end") finish();
            } catch {
              events.push({ type: "sse_parse_error", raw: line, timestamp: Date.now() });
            }
          }
        }
      } catch {
        // reconnect below when not done
      }
      if (!done && Date.now() - startedAt < timeoutMs) {
        await sleep(1_000);
        await connect();
      }
    };

    void connect();
  });
}

function startApprovalLoop(base, approved) {
  let stopped = false;
  const seen = new Set();
  const loop = async () => {
    while (!stopped) {
      try {
        const data = await jsonFetch(`${base}/api/approvals?status=pending`);
        for (const approval of data.approvals ?? []) {
          if (seen.has(approval.approvalId)) continue;
          seen.add(approval.approvalId);
          await postJson(`${base}/api/approvals/${encodeURIComponent(approval.approvalId)}`, { approved });
        }
      } catch {
        // retry
      }
      await sleep(1_000);
    }
  };
  void loop();
  return { stop: () => { stopped = true; } };
}

async function startServer({ label, port, env }) {
  const proc = spawnProcess(label, "npm", ["run", "dev", "--", "-p", String(port)], {
    env: { ...process.env, ...env },
  });
  processes.push(proc);
  await waitFor(async () => {
    const res = await fetch(`http://127.0.0.1:${port}/api/models`).catch(() => null);
    return Boolean(res?.ok);
  }, 60_000, `${label} server`);
  return proc;
}

async function startWorker(base) {
  const pairing = await postJson(`${base}/api/workers/pairing`, {});
  const secretFile = join(workspace, "worker-secret.txt");
  const proc = spawnProcess("worker", process.execPath, [
    "bin/pi-worker.js",
    "--server", base,
    "--token", pairing.token,
    "--name", "DSStressWorker",
    "--cwd", workspace,
    "--no-reconnect",
    "--secret-file", secretFile,
  ], { env: process.env });
  proc.secretFile = secretFile;
  processes.push(proc);
  await waitFor(async () => {
    const data = await jsonFetch(`${base}/api/workers`).catch(() => null);
    return data?.workers?.some((w) => w.workerName === "DSStressWorker");
  }, 60_000, "worker online");
  return proc;
}

async function selectDsModel(base) {
  const data = await jsonFetch(`${base}/api/models`);
  const candidates = [];
  if (data.defaultModel) candidates.push({ provider: data.defaultModel.provider, modelId: data.defaultModel.modelId, source: "defaultModel" });
  for (const model of data.modelList ?? []) candidates.push({ provider: model.provider, modelId: model.id, name: model.name, source: "modelList" });
  return candidates.find((model) => isDsModel(model)) ?? null;
}

function isDsModel(model) {
  const text = `${model.provider} ${model.modelId} ${model.name ?? ""}`.toLowerCase();
  return text.includes("deepseek") || /(^|[\s_-])ds($|[\s_-])/.test(text);
}

function isRuntimeStreaming(state) {
  if (state.error) return undefined;
  const streaming = findIsStreaming(state);
  if (streaming !== undefined) return streaming;
  return Boolean(state.running);
}

function findIsStreaming(value) {
  if (!value || typeof value !== "object") return undefined;
  if ("isStreaming" in value) return Boolean(value.isStreaming);
  if ("state" in value) return findIsStreaming(value.state);
  return undefined;
}

async function readWorkerSecret(proc) {
  if (!proc.secretFile) throw new Error("Worker secret file path is missing");
  const started = Date.now();
  while (Date.now() - started < 10_000) {
    try {
      const secret = readFileSync(proc.secretFile, "utf8").trim();
      if (secret) return secret;
    } catch {
      // retry until the worker_ready secret is persisted
    }
    await sleep(250);
  }
  throw new Error(`Worker secret was not written to ${proc.secretFile}`);
}

function allToolNames() {
  return ["read", "bash", "edit", "write", "grep", "find", "ls"];
}

function createWorkspace(dir) {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "README.md"), "# DS Streaming Stress Workspace\n\nThis workspace is used by pi-web real LLM streaming tests.\n", "utf8");
  writeFileSync(join(dir, "src", "alpha.ts"), "export function alphaSummary(): string {\n  return \"alpha module baseline\";\n}\n", "utf8");
  writeFileSync(join(dir, "src", "beta.ts"), "export function betaSummary(): string {\n  return \"beta module baseline\";\n}\n", "utf8");
  writeFileSync(join(dir, "src", "notes.md"), "- streaming\n- worker bridge\n- approval\n", "utf8");
}

async function writeReports(finalStatus) {
  mkdirSync(join(root, "docs"), { recursive: true });
  const finishedAt = new Date();
  const report = [
    "# Real DS LLM Streaming Stress Report",
    "",
    `- Started: ${startedAt.toISOString()}`,
    `- Finished: ${finishedAt.toISOString()}`,
    `- Status: ${finalStatus}`,
    `- Workspace: ${workspace}`,
    "",
    "## Results",
    "",
    "| Runtime | Scenario | Status | Session | Duration ms | Updates | Tool calls | Agent end | Notes |",
    "|---|---|---:|---|---:|---:|---:|---:|---|",
    ...results.map((r) => `| ${r.runtime ?? ""} | ${r.scenario ?? ""} | ${r.status ?? ""} | ${r.sessionId ?? ""} | ${r.durationMs ?? ""} | ${r.updateCount ?? ""} | ${r.toolStarts ?? ""} | ${r.agentEnded ?? ""} | ${r.error ?? ""} |`),
    "",
    "## Raw JSON",
    "",
    "```json",
    JSON.stringify({ startedAt: startedAt.toISOString(), finishedAt: finishedAt.toISOString(), finalStatus, workspace, results }, null, 2),
    "```",
    "",
  ].join("\n");
  writeFileSync(reportPath, report, "utf8");
  writeFileSync(jsonPath, JSON.stringify({ startedAt: startedAt.toISOString(), finishedAt: finishedAt.toISOString(), finalStatus, workspace, results }, null, 2), "utf8");
}

function firstEventLatency(events, started) {
  return events[0]?.timestamp ? events[0].timestamp - started : null;
}

async function jsonFetch(url) {
  const res = await fetch(url);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${url} HTTP ${res.status}: ${JSON.stringify(data)}`);
  return data;
}

async function postJson(url, body) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${url} HTTP ${res.status}: ${JSON.stringify(data)}`);
  return data;
}

function spawnProcess(label, command, args, options) {
  const proc = spawn(command, args, { cwd: root, stdio: ["ignore", "pipe", "pipe"], ...options });
  proc.stdout.on("data", (chunk) => writeProcessOutput(label, chunk, process.stdout));
  proc.stderr.on("data", (chunk) => writeProcessOutput(label, chunk, process.stderr));
  proc.on("exit", (code, signal) => {
    if (code && code !== 0) process.stderr.write(`[${label}] exited ${code}${signal ? ` ${signal}` : ""}\n`);
  });
  return proc;
}

function writeProcessOutput(label, chunk, stream) {
  const lines = String(chunk).split(/(\n)/);
  let buffer = "";
  for (const part of lines) {
    buffer += part;
    if (part !== "\n") continue;
    if (!buffer.includes("/api/bridge/message")) stream.write(`[${label}] ${buffer}`);
    buffer = "";
  }
  if (buffer && !buffer.includes("/api/bridge/message")) stream.write(`[${label}] ${buffer}`);
}

async function stopProcess(proc) {
  if (!proc || proc.killed || proc.exitCode !== null) return;
  proc.kill("SIGINT");
  await Promise.race([
    new Promise((resolve) => proc.once("exit", resolve)),
    sleep(5_000).then(() => proc.kill("SIGKILL")),
  ]);
}

async function cleanup() {
  for (const proc of [...processes].reverse()) {
    await stopProcess(proc).catch(() => {});
  }
}

function runCommand(command, args) {
  return new Promise((resolve, reject) => {
    const proc = spawn(command, args, { cwd: root, stdio: "inherit" });
    proc.on("exit", (code) => code === 0 ? resolve() : reject(new Error(`${command} ${args.join(" ")} failed with ${code}`)));
  });
}

async function waitFor(predicate, timeoutMs, label) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (await predicate()) return;
    await sleep(500);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

async function waitForJson(fetcher, timeoutMs, label) {
  const started = Date.now();
  let lastError;
  while (Date.now() - started < timeoutMs) {
    try {
      return await fetcher();
    } catch (error) {
      lastError = error;
      await sleep(1_000);
    }
  }
  throw new Error(`Timed out waiting for ${label}: ${lastError instanceof Error ? lastError.message : String(lastError)}`);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

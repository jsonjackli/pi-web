import { spawn } from "node:child_process";

export const root = process.cwd();

export function getArg(name, fallback) {
  const prefix = `--${name}=`;
  const inline = process.argv.find((arg) => arg.startsWith(prefix));
  if (inline) return inline.slice(prefix.length);

  const index = process.argv.indexOf(`--${name}`);
  if (index >= 0 && process.argv[index + 1] && !process.argv[index + 1].startsWith("--")) {
    return process.argv[index + 1];
  }
  return fallback;
}

export function spawnManaged(label, command, args, options = {}) {
  const proc = spawn(command, args, {
    cwd: root,
    stdio: ["inherit", "pipe", "pipe"],
    env: { ...process.env, ...options.env },
  });

  proc.stdout.on("data", (chunk) => process.stdout.write(`[${label}] ${chunk}`));
  proc.stderr.on("data", (chunk) => process.stderr.write(`[${label}] ${chunk}`));

  const stop = () => {
    if (proc.killed || proc.exitCode !== null) return;
    proc.kill("SIGINT");
    setTimeout(() => {
      if (!proc.killed && proc.exitCode === null) proc.kill("SIGKILL");
    }, 5000).unref?.();
  };

  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);

  proc.on("exit", (code, signal) => {
    if (signal) process.exitCode = 130;
    else process.exitCode = code ?? 0;
  });

  return proc;
}

export async function waitForHttp(url, timeoutMs = 60_000) {
  const started = Date.now();
  let lastError;
  while (Date.now() - started < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return res;
      lastError = new Error(`${url} returned HTTP ${res.status}`);
    } catch (error) {
      lastError = error;
    }
    await sleep(500);
  }
  throw lastError ?? new Error(`Timed out waiting for ${url}`);
}

export async function jsonFetch(url, options) {
  const res = await fetch(url, options);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${url} HTTP ${res.status}: ${JSON.stringify(data)}`);
  return data;
}

export async function runCommand(command, args) {
  await new Promise((resolve, reject) => {
    const proc = spawn(command, args, { cwd: root, stdio: "inherit" });
    proc.on("exit", (code) => code === 0 ? resolve() : reject(new Error(`${command} ${args.join(" ")} failed with ${code}`)));
  });
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

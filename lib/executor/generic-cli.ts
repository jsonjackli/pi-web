import { spawn } from "child_process";

const MAX_OUTPUT_CHARS = 24_000;

export interface GenericCliResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export function runGenericCliAdapter(input: {
  cwd: string;
  command: string;
  prompt: string;
  timeoutMs?: number;
  onEvent?: (event: { type: string; message: string; payload?: unknown }) => void;
}): Promise<GenericCliResult> {
  return new Promise((resolve, reject) => {
    input.onEvent?.({ type: "generic_cli_start", message: `Starting generic CLI: ${input.command}` });
    const child = spawn(input.command, {
      cwd: input.cwd,
      shell: true,
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, PI_EXECUTOR_PROMPT: input.prompt },
    });
    let stdout = "";
    let stderr = "";
    const timeout = setTimeout(() => {
      child.kill("SIGTERM");
      reject(new Error("Generic CLI adapter timed out."));
    }, input.timeoutMs ?? 4 * 60 * 60 * 1000);

    child.stdout.on("data", (chunk) => {
      stdout = compact(`${stdout}${chunk.toString()}`);
    });
    child.stderr.on("data", (chunk) => {
      stderr = compact(`${stderr}${chunk.toString()}`);
    });
    child.on("error", (error) => {
      clearTimeout(timeout);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timeout);
      const result = { exitCode: code ?? 1, stdout, stderr };
      input.onEvent?.({ type: "generic_cli_end", message: `Generic CLI exited with code ${result.exitCode}.`, payload: result });
      resolve(result);
    });
    child.stdin.write(input.prompt);
    child.stdin.end();
  });
}

function compact(value: string): string {
  if (value.length <= MAX_OUTPUT_CHARS) return value;
  return `${value.slice(0, MAX_OUTPUT_CHARS)}\n...[truncated]...`;
}

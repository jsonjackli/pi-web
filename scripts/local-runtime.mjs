#!/usr/bin/env node

import { join } from "node:path";
import { getArg, spawnManaged, waitForHttp } from "./runtime-common.mjs";

const port = Number(getArg("port", process.env.PI_LOCAL_PORT ?? 30145));
const host = getArg("host", process.env.PI_HOST ?? "127.0.0.1");
const nextBin = join(process.cwd(), "node_modules", "next", "dist", "bin", "next");

const server = spawnManaged("local", process.execPath, [nextBin, "dev", "--webpack", "-p", String(port), "-H", host], {
  env: { PI_RUNTIME_MODE: "local" },
});

try {
  await waitForHttp(`http://${host}:${port}/api/models`);
  console.log("");
  console.log(`Local runtime ready: http://${host}:${port}`);
  console.log("This mode runs AgentSession in the Next.js process on this machine.");
  console.log("Stop with Ctrl+C.");
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  server.kill("SIGINT");
  process.exitCode = 1;
}

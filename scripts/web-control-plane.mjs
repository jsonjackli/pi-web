#!/usr/bin/env node

import { join } from "node:path";
import { getArg, jsonFetch, spawnManaged, waitForHttp } from "./runtime-common.mjs";

const port = Number(getArg("port", process.env.PI_WEB_PORT ?? 30146));
const host = getArg("host", process.env.PI_HOST ?? "127.0.0.1");
const publicUrl = getArg("public-url", process.env.PI_WORKER_PUBLIC_BRIDGE_URL ?? `http://${host}:${port}`);
const nextBin = join(process.cwd(), "node_modules", "next", "dist", "bin", "next");

const server = spawnManaged("web", process.execPath, [nextBin, "dev", "--webpack", "-p", String(port), "-H", host], {
  env: {
    PI_RUNTIME_MODE: "remote",
    PI_WORKER_PUBLIC_BRIDGE_URL: publicUrl,
  },
});

try {
  await waitForHttp(`http://${host}:${port}/api/models`);
  const pairing = await jsonFetch(`http://${host}:${port}/api/workers/pairing`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ serverUrl: publicUrl }),
  });

  console.log("");
  console.log(`Remote web/control-plane ready: http://${host}:${port}`);
  console.log("This mode does not run local tools by itself; start a worker in another terminal:");
  console.log("");
  console.log(`bash scripts/pi-macos.sh runtime ${publicUrl} --token ${pairing.token} --cwd ${process.cwd()}`);
  console.log("");
  console.log("Verify workers with:");
  console.log(`curl -s http://${host}:${port}/api/workers | jq`);
  console.log("Stop with Ctrl+C.");
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  server.kill("SIGINT");
  process.exitCode = 1;
}

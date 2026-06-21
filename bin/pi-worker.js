#!/usr/bin/env node

(async () => {
  const { existsSync } = await import("node:fs");
  const { dirname, join } = await import("node:path");

  const __dirname = dirname(process.argv[1]);
  const entrypoint = join(__dirname, "..", "packages", "pi-worker", "dist", "packages", "pi-worker", "src", "index.js");

  if (!existsSync(entrypoint)) {
    console.error("pi-worker is not built. Run `npm run worker:build` first.");
    process.exit(1);
  }

  const worker = await import(entrypoint);
  worker.runPiWorker(process.argv.slice(2));
})().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});

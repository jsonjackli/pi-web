import { parseWorkerArgs } from "./config";
import { PiWorkerBridgeClient } from "./bridge-client";
import { PiWorkerPollingClient } from "./polling-client";

export function runPiWorker(argv = process.argv.slice(2)): void {
  const config = parseWorkerArgs(argv);
  const client = config.serverUrl.startsWith("ws://") || config.serverUrl.startsWith("wss://")
    ? new PiWorkerBridgeClient(config)
    : new PiWorkerPollingClient(config);
  client.connect();
}

if (process.argv[1]?.endsWith("pi-worker")) {
  runPiWorker();
}

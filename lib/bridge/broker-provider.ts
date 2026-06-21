import { BridgeBroker } from "./broker";

declare global {
  var __piBridgeBroker: BridgeBroker | undefined;
}

export function getBridgeBroker(): BridgeBroker {
  if (!globalThis.__piBridgeBroker) {
    globalThis.__piBridgeBroker = new BridgeBroker();
  }
  return globalThis.__piBridgeBroker;
}


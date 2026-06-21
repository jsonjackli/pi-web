type PiCodingAgentModule = typeof import("@earendil-works/pi-coding-agent");

const nativeImport = new Function("specifier", "return import(specifier)") as (specifier: string) => Promise<PiCodingAgentModule>;
let piCodingAgentPromise: Promise<PiCodingAgentModule> | undefined;

export function loadPiCodingAgent(): Promise<PiCodingAgentModule> {
  piCodingAgentPromise ??= nativeImport("@earendil-works/pi-coding-agent");
  return piCodingAgentPromise;
}

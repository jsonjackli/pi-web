import { NextResponse } from "next/server";
import { getBridgeBroker } from "@/lib/bridge/broker-provider";
import { BRIDGE_PROTOCOL_VERSION } from "@/lib/bridge/protocol";
import packageJson from "@/package.json";

export async function GET() {
  const workers = getBridgeBroker().diagnostics().workers.map((worker) => ({
    ...worker,
    upgradeRecommended: worker.protocolVersion !== BRIDGE_PROTOCOL_VERSION || Boolean(worker.version && worker.version !== packageJson.version),
  }));
  return NextResponse.json({
    workers,
    serverVersion: packageJson.version,
    protocolVersion: BRIDGE_PROTOCOL_VERSION,
    minimumProtocolVersion: BRIDGE_PROTOCOL_VERSION,
  });
}

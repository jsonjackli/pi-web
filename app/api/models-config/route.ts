import { NextResponse } from "next/server";
import { getBridgeBroker } from "@/lib/bridge/broker-provider";
import { readModelsJson, writeModelsJson, type ModelsJson } from "@/lib/models-config";

export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json(readModelsJson());
}

export async function PUT(req: Request) {
  try {
    const body = await req.json() as ModelsJson;
    writeModelsJson(body);
    const sync = await syncOnlineWorkers();
    return NextResponse.json({ success: true, ...sync });
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}

async function syncOnlineWorkers(): Promise<{ syncedWorkers: number; syncErrors: Array<{ workerId: string; error: string }> }> {
  const broker = getBridgeBroker();
  const workers = broker.onlineWorkers();
  const results = await Promise.allSettled(workers.map((worker) => (
    broker.sendCommand({
      workerId: worker.workerId,
      name: "sync_models_config",
      timeoutMs: 15_000,
      idempotencyKey: `models-config:${Date.now()}`,
    })
  )));

  const syncErrors: Array<{ workerId: string; error: string }> = [];
  results.forEach((result, index) => {
    if (result.status === "rejected") {
      syncErrors.push({
        workerId: workers[index]?.workerId ?? "unknown",
        error: result.reason instanceof Error ? result.reason.message : String(result.reason),
      });
    }
  });

  return { syncedWorkers: workers.length - syncErrors.length, syncErrors };
}

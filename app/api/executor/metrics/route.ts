import { NextResponse } from "next/server";
import { buildExecutorMetrics } from "@/lib/executor/analytics";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return NextResponse.json({ metrics: await buildExecutorMetrics() });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 });
  }
}

import { NextResponse } from "next/server";
import { readRuntimeConfig } from "@/lib/bridge/runtime-config-store";

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const config = readRuntimeConfig(id);
  if (!config) {
    return NextResponse.json({ error: "Runtime config not found or expired" }, { status: 404 });
  }
  return NextResponse.json(config);
}

import { NextResponse } from "next/server";
import { searchExecutorKnowledge } from "@/lib/executor/analytics";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    const query = new URL(req.url).searchParams.get("q") ?? "";
    return NextResponse.json({ tickets: await searchExecutorKnowledge(query) });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 });
  }
}

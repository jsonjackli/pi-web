import { NextResponse } from "next/server";
import { extractSuccessfulPatternsAsSkill } from "@/lib/executor/skill-extractor";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return new NextResponse(await extractSuccessfulPatternsAsSkill(), {
      headers: { "content-type": "text/markdown; charset=utf-8" },
    });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 });
  }
}

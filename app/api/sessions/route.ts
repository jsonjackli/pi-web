import { NextResponse } from "next/server";
import { getAgentRuntime } from "@/lib/agent-runtime-provider";

export async function GET() {
  try {
    const sessions = await getAgentRuntime().listSessions();
    return NextResponse.json({ sessions });
  } catch (error) {
    return NextResponse.json(
      { error: String(error) },
      { status: 500 }
    );
  }
}

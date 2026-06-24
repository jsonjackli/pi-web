import { NextResponse } from "next/server";
import { requireExecutorRole } from "@/lib/executor/auth";
import { upsertScheduledTask } from "@/lib/executor/store";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    const forbidden = requireExecutorRole(req, "maintainer");
    if (forbidden) return forbidden;
    const body = await req.json().catch(() => ({})) as {
      name?: string;
      prompt?: string;
      cron?: string;
      repo?: { repoUrl?: string; localPath?: string; baseBranch?: string; validationCommand?: string };
    };
    const prompt = body.prompt?.trim() || "Run production canary checks and report regressions, failures, and suspected causes.";
    const task = await upsertScheduledTask({
      name: body.name?.trim() || "Production canary checks",
      kind: "canary",
      prompt,
      cron: body.cron,
      repo: body.repo,
      enabled: true,
    });
    return NextResponse.json({ task });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 });
  }
}

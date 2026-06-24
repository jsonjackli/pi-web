import { NextResponse } from "next/server";
import { existsSync } from "fs";
import { getAgentRuntime } from "@/lib/agent-runtime-provider";
import { getBridgeBroker } from "@/lib/bridge/broker-provider";
import { enforceModelPolicy } from "@/lib/model-policy";

// POST /api/agent/new  body: { cwd: string; type: string; message: string; ... }
// Spawns a brand-new pi session and immediately sends the first command.
// Returns { sessionId, data } where sessionId is pi's real session id.
export async function POST(req: Request) {
  try {
    const body = await req.json() as { cwd?: string; [key: string]: unknown };
    const { cwd, ...command } = body;

    if (!cwd || typeof cwd !== "string") {
      return NextResponse.json({ error: "cwd is required" }, { status: 400 });
    }
    const remoteWorkspace = findRemoteWorkspace(cwd);
    if (!existsSync(cwd) && !remoteWorkspace) {
      return NextResponse.json({ error: `Directory does not exist: ${cwd}` }, { status: 400 });
    }

    // Use a one-time key so the runtime start lock doesn't conflict with real session ids
    const { provider, modelId, toolNames, thinkingLevel, ...promptCommand } = command as { provider?: string; modelId?: string; toolNames?: string[]; thinkingLevel?: string; [key: string]: unknown };
    const effectiveModel = enforceModelPolicy(provider && modelId ? { provider, modelId } : null);

    const tempKey = `__new__${Date.now()}`;
    const runtime = getAgentRuntime();
    const { session, realSessionId } = await runtime.startSession({
      sessionId: tempKey,
      sessionFile: "",
      cwd,
      workerId: remoteWorkspace?.workerId,
      workspaceId: remoteWorkspace?.workspaceId,
      ...(effectiveModel ? { model: effectiveModel } : {}),
      toolNames,
    });

    // Keep the files-route allowed-roots cache (see app/api/files/[...path]/route.ts)
    // in sync so the new cwd is immediately readable via /api/files. Without this,
    // a file request under a brand-new cwd would 403 for up to the cache TTL.
    globalThis.__piAllowedRootsCache?.roots.add(cwd);

    // Apply pre-selected model before sending the prompt
    if (effectiveModel) {
      await session.send({ type: "set_model", provider: effectiveModel.provider, modelId: effectiveModel.modelId });
    }

    // Apply pre-selected thinking level before sending the prompt
    if (thinkingLevel) {
      await session.send({ type: "set_thinking_level", level: thinkingLevel });
    }

    const result = await session.send(promptCommand);

    return NextResponse.json({ success: true, sessionId: realSessionId, data: result });
  } catch (error) {
    return NextResponse.json(errorResponse(error), { status: 500 });
  }
}

function findRemoteWorkspace(cwd: string): { workerId: string; workspaceId: string } | null {
  const workers = getBridgeBroker().diagnostics().workers;
  for (const worker of workers) {
    for (const workspace of worker.workspaces ?? []) {
      if (workspace.enabled === false) continue;
      if (workspace.cwd === cwd) return { workerId: worker.workerId, workspaceId: workspace.workspaceId };
    }
  }
  return null;
}

function errorResponse(error: unknown): { error: string; code?: string; details?: unknown } {
  const record = error as { code?: unknown; details?: unknown; message?: unknown };
  const code = typeof record.code === "string" ? record.code : undefined;
  const message = typeof record.message === "string" ? record.message : String(error);
  return {
    error: code ? `${code}: ${message.replace(new RegExp(`^${code}:\\s*`), "")}` : message,
    ...(code ? { code } : {}),
    ...(record.details ? { details: record.details } : {}),
  };
}

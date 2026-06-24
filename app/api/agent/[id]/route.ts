import { NextResponse } from "next/server";
import { getAgentRuntime } from "@/lib/agent-runtime-provider";
import { enforceModelPolicy } from "@/lib/model-policy";

// POST /api/agent/[id] - Send a command to an existing session
export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;

  try {
    const body = await req.json() as { type: string; provider?: string; modelId?: string; [key: string]: unknown };
    const command = body.type === "set_model"
      ? {
          ...body,
          ...(() => {
            const model = enforceModelPolicy(body.provider && body.modelId ? { provider: body.provider, modelId: body.modelId } : null);
            return model ? { provider: model.provider, modelId: model.modelId } : {};
          })(),
        }
      : body;
    const result = await getAgentRuntime().sendCommand(id, command);

    return NextResponse.json({ success: true, data: result });
  } catch (error) {
    if ((error as Error & { status?: number }).status === 404) {
      return NextResponse.json({ error: "Session not found" }, { status: 404 });
    }
    return NextResponse.json(errorResponse(error), { status: 500 });
  }
}

// GET /api/agent/[id] - Get current agent state
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;

  try {
    return NextResponse.json(await getAgentRuntime().getState(id));
  } catch (error) {
    return NextResponse.json(errorResponse(error), { status: 500 });
  }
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

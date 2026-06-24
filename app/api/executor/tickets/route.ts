import { NextResponse } from "next/server";
import { requireExecutorRole } from "@/lib/executor/auth";
import { createExecutionTicket, listExecutionTickets, updateExecutionTicket } from "@/lib/executor/store";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return NextResponse.json({ tickets: await listExecutionTickets() });
  } catch (error) {
    return NextResponse.json(errorResponse(error), { status: 500 });
  }
}

export async function POST(req: Request) {
  try {
    const forbidden = requireExecutorRole(req, "developer");
    if (forbidden) return forbidden;
    const body = await req.json().catch(() => ({}));
    const input = body as {
      title?: string;
      goal?: string;
      acceptanceCriteria?: string;
      tenantId?: string;
      sourceRequirementId?: string;
      repo?: {
        repoUrl?: string;
        localPath?: string;
        baseBranch?: string;
        validationCommand?: string;
      };
      resourceRefs?: {
        id?: string;
        type?: "requirement" | "knowledge" | "prototype" | "document" | "repository" | "other";
        title?: string;
        url?: string;
        description?: string;
      }[];
      agentProvider?: "pi" | "codex" | "claude" | "gemini" | "generic-cli";
      agentProfileId?: string;
    };
    if (!input.title?.trim()) return NextResponse.json({ error: "title is required" }, { status: 400 });
    if (!input.goal?.trim()) return NextResponse.json({ error: "goal is required" }, { status: 400 });
    let ticket = await createExecutionTicket({
      title: input.title,
      goal: input.goal,
      acceptanceCriteria: input.acceptanceCriteria,
      tenantId: input.tenantId,
      sourceRequirementId: input.sourceRequirementId,
      repo: input.repo,
      resourceRefs: (input.resourceRefs ?? [])
        .filter((item) => item.title?.trim())
        .map((item, index) => ({
          id: item.id || `resource-${index + 1}`,
          type: item.type ?? "other",
          title: item.title!.trim(),
          url: item.url?.trim() || undefined,
          description: item.description?.trim() || undefined,
      })),
      agentProvider: input.agentProvider,
      agentProfileId: input.agentProfileId,
    });
    if (input.agentProfileId) {
      ticket = await updateExecutionTicket(ticket.id, { agentProfileId: input.agentProfileId });
    }
    return NextResponse.json({ ticket });
  } catch (error) {
    return NextResponse.json(errorResponse(error), { status: 500 });
  }
}

function errorResponse(error: unknown) {
  return { error: error instanceof Error ? error.message : String(error) };
}

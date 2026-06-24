import { createHmac, timingSafeEqual } from "crypto";
import { NextResponse } from "next/server";
import { createExecutionTicket } from "@/lib/executor/store";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    const rawBody = await req.text();
    const authError = validateRequirementWebhookAuth(req, rawBody);
    if (authError) return authError;

    const body = safeParseJson(rawBody);
    const input = body as {
      tenantId?: string;
      requirementId?: string;
      title?: string;
      description?: string;
      goal?: string;
      acceptanceCriteria?: string;
      repoUrl?: string;
      localPath?: string;
      baseBranch?: string;
      validationCommand?: string;
      resources?: {
        id?: string;
        type?: "requirement" | "knowledge" | "prototype" | "document" | "repository" | "other";
        title?: string;
        url?: string;
        description?: string;
      }[];
    };
    const tenantId = input.tenantId?.trim() || req.headers.get("x-requirement-tenant")?.trim() || undefined;
    const tenantError = validateTenant(tenantId);
    if (tenantError) return tenantError;
    if (!input.title?.trim()) return NextResponse.json({ error: "title is required" }, { status: 400 });
    const goal = input.goal?.trim() || input.description?.trim();
    if (!goal) return NextResponse.json({ error: "goal or description is required" }, { status: 400 });

    const ticket = await createExecutionTicket({
      tenantId,
      sourceRequirementId: input.requirementId,
      title: input.title,
      goal,
      acceptanceCriteria: input.acceptanceCriteria,
      repo: {
        repoUrl: input.repoUrl,
        localPath: input.localPath,
        baseBranch: input.baseBranch,
        validationCommand: input.validationCommand,
      },
      resourceRefs: (input.resources ?? []).filter((resource) => resource.title?.trim()).map((resource, index) => ({
        id: resource.id || `requirement-resource-${index + 1}`,
        type: resource.type ?? "requirement",
        title: resource.title!.trim(),
        url: resource.url?.trim() || undefined,
        description: resource.description?.trim() || undefined,
      })),
    });

    return NextResponse.json({ ticket });
  } catch (error) {
    const status = typeof (error as { status?: unknown }).status === "number" ? (error as { status: number }).status : 500;
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status });
  }
}

function safeParseJson(rawBody: string): unknown {
  if (!rawBody.trim()) return {};
  try {
    return JSON.parse(rawBody);
  } catch {
    throw Object.assign(new Error("Invalid JSON body."), { status: 400 });
  }
}

function validateRequirementWebhookAuth(req: Request, rawBody: string): NextResponse | null {
  const expected = process.env.PI_EXECUTOR_REQUIREMENT_WEBHOOK_TOKEN;
  if (expected) {
    const header = req.headers.get("authorization") ?? "";
    if (!safeEqual(header, `Bearer ${expected}`)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const signatureSecret = process.env.PI_EXECUTOR_REQUIREMENT_WEBHOOK_SECRET;
  if (signatureSecret) {
    const expectedSignature = `sha256=${createHmac("sha256", signatureSecret).update(rawBody).digest("hex")}`;
    const providedSignature = req.headers.get("x-pi-signature") ?? req.headers.get("x-hub-signature-256") ?? "";
    if (!safeEqual(providedSignature, expectedSignature)) return NextResponse.json({ error: "invalid signature" }, { status: 401 });
  }

  return null;
}

function validateTenant(tenantId: string | undefined): NextResponse | null {
  const allowedTenants = (process.env.PI_EXECUTOR_ALLOWED_TENANTS ?? "")
    .split(",")
    .map((tenant) => tenant.trim())
    .filter(Boolean);
  if (allowedTenants.length === 0) return null;
  if (tenantId && allowedTenants.includes(tenantId)) return null;
  return NextResponse.json({ error: "tenant is not allowed" }, { status: 403 });
}

function safeEqual(actual: string, expected: string): boolean {
  const actualBuffer = Buffer.from(actual);
  const expectedBuffer = Buffer.from(expected);
  if (actualBuffer.byteLength !== expectedBuffer.byteLength) return false;
  return timingSafeEqual(actualBuffer, expectedBuffer);
}

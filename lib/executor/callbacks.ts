import type { ExecutionRun, ExecutionTicket, RequirementCallbackEvent } from "./types";
import {
  createRequirementCallbackEvent,
  getRequirementCallbackEvent,
  updateRequirementCallbackEvent,
} from "./store";
import { redactJson, redactSecrets } from "./redaction";

const MAX_RESPONSE_CHARS = 4_000;

export async function enqueueRequirementCallback(input: {
  ticket: ExecutionTicket;
  run: ExecutionRun;
  eventType: RequirementCallbackEvent["eventType"];
}): Promise<RequirementCallbackEvent> {
  const occurredAt = new Date().toISOString();
  const event = await createRequirementCallbackEvent({
    eventType: input.eventType,
    ticketId: input.ticket.id,
    ticketKey: input.ticket.key,
    tenantId: input.ticket.tenantId,
    sourceRequirementId: input.ticket.sourceRequirementId,
    runId: input.run.id,
    status: input.run.status,
    deliveryStatus: "pending",
    payload: {
      eventId: "",
      eventType: input.eventType,
      ticketId: input.ticket.id,
      ticketKey: input.ticket.key,
      tenantId: input.ticket.tenantId,
      sourceRequirementId: input.ticket.sourceRequirementId,
      runId: input.run.id,
      status: input.run.status,
      summary: input.run.summary,
      prUrl: input.run.prUrl,
      commitSha: input.run.commitSha,
      failureReason: input.run.failureReason,
      occurredAt,
    },
  });
  await updateRequirementCallbackEvent(event.id, { deliveryStatus: "pending" });
  return sendRequirementCallback(event.id);
}

export async function sendRequirementCallback(eventId: string): Promise<RequirementCallbackEvent> {
  const event = await getRequirementCallbackEvent(eventId);
  if (!event) throw Object.assign(new Error("Callback event not found"), { status: 404 });
  const callbackUrl = process.env.PI_EXECUTOR_REQUIREMENT_CALLBACK_URL;
  if (!callbackUrl) {
    return updateRequirementCallbackEvent(event.id, {
      deliveryStatus: "skipped",
      attempts: event.attempts + 1,
      error: "PI_EXECUTOR_REQUIREMENT_CALLBACK_URL is not configured.",
    });
  }

  try {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (process.env.PI_EXECUTOR_REQUIREMENT_CALLBACK_TOKEN) {
      headers.authorization = `Bearer ${process.env.PI_EXECUTOR_REQUIREMENT_CALLBACK_TOKEN}`;
    }
    const response = await fetch(callbackUrl, {
      method: "POST",
      headers,
      body: JSON.stringify(redactJson({ ...event.payload, eventId: event.id })),
    });
    const responseBody = compact(await response.text().catch(() => ""));
    return updateRequirementCallbackEvent(event.id, {
      attempts: event.attempts + 1,
      deliveryStatus: response.ok ? "sent" : "failed",
      statusCode: response.status,
      responseBody,
      error: response.ok ? undefined : `HTTP ${response.status}`,
    });
  } catch (error) {
    return updateRequirementCallbackEvent(event.id, {
      attempts: event.attempts + 1,
      deliveryStatus: "failed",
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

function compact(value: string): string {
  const redacted = redactSecrets(value);
  return redacted.length > MAX_RESPONSE_CHARS ? `${redacted.slice(0, MAX_RESPONSE_CHARS)}\n...[truncated]...` : redacted;
}

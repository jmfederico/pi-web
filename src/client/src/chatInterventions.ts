import type { ChatPart } from "./chatTypes";

const REQUEST_HUMAN_INTERVENTION_TOOL = "request_human_intervention";

/**
 * The request an agent addressed to the user when it stopped for input.
 * Any successful tool result may carry `details.reason` with the generic
 * intervention signal. Sessions saved before results carried the reason fall
 * back to the validated arguments of the core tool.
 */
export function interventionRequest(part: ChatPart): { reason: string; context?: string } | undefined {
  if (part.type !== "toolExecution" || part.status !== "success") return undefined;
  if (!isRecord(part.details) || part.details["interventionRequired"] !== true) return undefined;
  const coreRequest = part.toolName === REQUEST_HUMAN_INTERVENTION_TOOL;
  const reason = nonEmptyString(part.details["reason"])
    ?? (coreRequest && isRecord(part.args) ? nonEmptyString(part.args["reason"]) : undefined);
  if (reason === undefined) return undefined;
  const context = coreRequest ? nonEmptyString(part.details["context"]) : undefined;
  return { reason, ...(context === undefined ? {} : { context }) };
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

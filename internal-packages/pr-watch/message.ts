import type { ActivityItem } from "./activity.js";

export interface NotificationInput {
  readonly label: string;
  readonly url: string;
  readonly items: readonly ActivityItem[];
  /** Set for the last message of a subscription. */
  readonly ending?: "merged" | "closed";
}

/** Wake the session without including GitHub-authored content. */
export function composeNotification(input: NotificationInput): string {
  const pr = `[${input.label}](${input.url})`;
  if (input.ending !== undefined) return `[PR watch] ${pr} was ${input.ending}.`;

  const reasons: string[] = [];
  if (input.items.some(({ key }) => key.startsWith("review:"))) reasons.push("new review activity");
  const comments = input.items.filter(({ key }) => key.startsWith("review-comment:") || key.startsWith("comment:")).length;
  if (comments > 0) reasons.push(`${String(comments)} comment ${comments === 1 ? "update" : "updates"}`);
  if (input.items.some(({ key }) => key.startsWith("rate-limit:"))) reasons.push("review rate limit");
  if (reasons.length === 0) reasons.push("review check finished");
  return `[PR watch] CodeRabbit on ${pr}: ${reasons.join(", ")}.`;
}

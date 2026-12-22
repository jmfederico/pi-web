import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { charterReviewFile, digest, readInPlaceDraft, saveCharterReview, verifyCharterReview } from "./packet.js";
import { relayFileLink } from "./packetLinks.js";

const questions = {
  current: { prefix: "relay-approval:", text: "Start this Relay in this conversation?" },
  worktree: { prefix: "relay-worktree-approval:", text: "Start this Relay in the new worktree?" },
};
const options = [
  { value: "start", label: "Approve and start" },
  { value: "revise", label: "Revise" },
  { value: "cancel", label: "Cancel" },
];

type TranscriptBranch = ReturnType<ExtensionContext["sessionManager"]["getBranch"]>;

export interface RelayApprovalForm {
  context: string;
  questions: [{ id: string; question: string; options: typeof options }];
}

export function relayApprovalForm(kind: keyof typeof questions, name: string, charterHash: string, targetDetails: string[] = []): RelayApprovalForm {
  const { prefix, text } = questions[kind];
  return {
    context: [relayFileLink(name, charterReviewFile(charterHash), "Open charter for review"), ...targetDetails].join("\n\n"),
    questions: [{ id: prefix + charterHash, question: text, options }],
  };
}

export async function reviewRelayDraft(cwd: string, name: string, sessionId: string, signal?: AbortSignal): Promise<RelayApprovalForm> {
  const { directory, charter } = await readInPlaceDraft(cwd, name, sessionId);
  await saveCharterReview(directory, charter, signal);
  return relayApprovalForm("current", name, digest(charter));
}

export async function approvedDraftHash(cwd: string, name: string, sessionId: string, getBranch: () => TranscriptBranch): Promise<string> {
  const { directory, charter } = await readInPlaceDraft(cwd, name, sessionId);
  const charterHash = digest(charter);
  requireRelayApproval(getBranch(), relayApprovalForm("current", name, charterHash));
  await verifyCharterReview(directory, charterHash);
  return charterHash;
}

function record(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return;
  // oxlint-disable-next-line typescript/consistent-type-assertions -- validated object shape; all fields remain unknown
  return value as Record<string, unknown>;
}

function isRelayApproval(question: unknown): boolean {
  const id = record(question)?.["id"];
  return typeof id === "string" && Object.values(questions).some(({ prefix }) => id.startsWith(prefix));
}

export function requireRelayApproval(branch: TranscriptBranch, form: RelayApprovalForm): void {
  const [expected] = form.questions;
  let outcome: Record<string, unknown> | undefined;
  // A later review (even unanswered), skip, or user message invalidates an older approval.
  for (const entry of [...branch].reverse()) {
    if (entry.type === "custom_message" && entry.customType === "pi-web.ask.answers") {
      const details = record(entry.details);
      if (outcome === undefined && Array.isArray(details?.["questions"]) && details["questions"].some((response: unknown) => isRelayApproval(record(response)?.["question"]))) {
        outcome = details;
      }
      continue;
    }
    if (entry.type !== "message") continue;
    const message = entry.message;
    if (message.role === "user") break;
    if (message.role !== "toolResult" || message.toolName !== "ask_user" || message.isError) continue;
    const ask = record(record(message.details)?.["ask"]);
    const posted = ask?.["questions"];
    if (!Array.isArray(posted) || !posted.some(isRelayApproval)) continue;
    const question = record(posted[0]);
    const choices = question?.["options"];
    const exactQuestion = posted.length === 1 && question?.["id"] === expected.id && question["question"] === expected.question
      && question["multiple"] !== true && question["detail"] === undefined
      && Array.isArray(choices) && choices.length === expected.options.length
      && expected.options.every((choice, index) => {
        const option = record(choices[index]);
        return option?.["value"] === choice.value && option["label"] === choice.label && option["detail"] === undefined;
      });
    if (exactQuestion && ask?.["context"] === form.context && typeof ask["askId"] === "string"
      && outcome?.["askId"] === ask["askId"] && outcome["reason"] === "submitted" && Array.isArray(outcome["questions"]) && outcome["questions"].length === 1) {
      const response = record(outcome["questions"][0]);
      const values = response?.["values"];
      if (record(response?.["question"])?.["id"] === expected.id && response?.["answered"] === true && response["otherText"] === undefined
        && response["comment"] === undefined && Array.isArray(values) && values.length === 1 && values[0] === "start") return;
    }
    break;
  }
  throw new Error("This Relay needs a current Approve and start selection on the unchanged review form.");
}

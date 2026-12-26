import type { PluginHelperError } from "../../plugin-api";
import { localization } from "./localization/browser";
import definitions from "./components/chatActions.messages";

export const chatActionMessages = localization.registerMessages("core.chatActions", definitions);

type HistoryActionErrorKey = "conversationUnavailable" | "draftActionPending" | "historyUnavailable" | "messageUnavailable" | "treeUnavailable";

/** Retain the presentation key so existing action feedback follows language changes. Doubles as a plugin refusal. */
export class HistoryActionError extends Error implements PluginHelperError {
  override readonly name = "PluginHelperError";
  readonly code = "unavailable";
  constructor(private readonly key: HistoryActionErrorKey) { super(); }
  override get message(): string { return chatActionMessages.t(this.key); }
}

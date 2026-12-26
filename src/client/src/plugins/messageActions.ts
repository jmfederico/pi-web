import type { DisplayedMessageActionAvailabilityContext, DisplayedMessageActionMessage, MessageActionAvailabilityContextV5 as MessageActionAvailabilityContext, MessageActionContribution, MessageActionMessageV5 as MessageActionMessage } from "../../../plugin-api";
import { chatFallbackParts, type ChatLine, type ChatPart } from "../chatTypes";
import type { WorkspacePluginBinding } from "./types";
import type { Workspace } from "../api";

// Entry and display checks share a detached session snapshot. Preserve the
// host's workspace provenance without adding fields to legacy public inputs.
const messageWorkspaces = new WeakMap<MessageActionAvailabilityContext["session"], Workspace>();

export function bindMessageActionWorkspace(session: MessageActionAvailabilityContext["session"], workspace: Workspace): void {
  messageWorkspaces.set(session, workspace);
}

export function messageActionWorkspace(session: MessageActionAvailabilityContext["session"]): Workspace | undefined {
  return messageWorkspaces.get(session);
}

export type RegisteredMessageAction = MessageActionContribution & {
  readonly binding: WorkspacePluginBinding;
  readonly machineId?: string;
};

export interface AvailableMessageAction {
  readonly action: RegisteredMessageAction;
  readonly enabled: boolean;
  readonly ariaLabel: string;
}

export function messageActionMessage(message: ChatLine, role = message.role): MessageActionMessage | undefined {
  if (message.entryId === undefined) return undefined;
  return Object.freeze({
    entryId: message.entryId,
    ...(message.parts.some((part) => part.type === "askUserQuestion") ? { isQuestion: true } : {}),
    role,
    text: originalTexts(message.parts).join("\n\n"),
  });
}

export function displayedMessageActionMessage(message: ChatLine): DisplayedMessageActionMessage {
  return Object.freeze({
    ...(message.entryId === undefined ? {} : { entryId: message.entryId }),
    role: message.role,
    text: originalTexts(message.parts).map((text) => text.trim()).filter(Boolean).join("\n\n"),
  });
}

function originalTexts(parts: readonly ChatPart[]): string[] {
  return chatFallbackParts(parts).flatMap((part) => part.type === "text" ? [part.text] : []);
}

export function availableMessageActions(
  actions: readonly RegisteredMessageAction[],
  context: MessageActionAvailabilityContext,
): readonly AvailableMessageAction[] {
  return actions.filter((action) => action.target !== "display").filter((action) => action.visible?.(context) ?? true)
    .map((action) => ({ action, enabled: action.enabled?.(context) ?? true, ariaLabel: action.ariaLabel?.(context) ?? action.title }));
}

export function availableDisplayedMessageActions(
  actions: readonly RegisteredMessageAction[],
  context: DisplayedMessageActionAvailabilityContext,
): readonly AvailableMessageAction[] {
  return actions.filter((action) => action.target === "display").filter((action) => action.visible?.(context) ?? true)
    .map((action) => ({ action, enabled: action.enabled?.(context) ?? true, ariaLabel: action.ariaLabel?.(context) ?? action.title }));
}

/** Transcript projections keep unchanged ChatLine identities across stream updates. */
export class MessageActionAvailabilityCache {
  private inputs = "";
  private actions: readonly RegisteredMessageAction[] = [];
  private messages = new WeakMap<ChatLine, Map<string, readonly AvailableMessageAction[]>>();

  /** Invalidate localized labels without retiring pending invocations or transient feedback. */
  invalidate(): void {
    this.messages = new WeakMap();
  }

  get(
    message: ChatLine,
    actions: readonly RegisteredMessageAction[],
    context: Omit<MessageActionAvailabilityContext, "message">,
    displayed: ChatLine = message,
    includeEntryActions = true,
  ): readonly AvailableMessageAction[] {
    const workspace = messageActionWorkspace(context.session);
    const inputs = JSON.stringify([context.machine, context.session, workspace?.projectId, workspace?.id]);
    if (inputs !== this.inputs || actions.length !== this.actions.length || actions.some((action, index) => action !== this.actions[index])) {
      this.inputs = inputs;
      this.actions = actions;
      this.messages = new WeakMap();
    }
    // One source can have several headers with the same role (thinking/text).
    // Include canonical status: another slice can take ownership of entry actions
    // without changing this source or displayed snapshot during a stream update.
    const snapshot = displayedMessageActionMessage(displayed);
    const key = JSON.stringify([snapshot.role, snapshot.text, includeEntryActions]);
    const slices = this.messages.get(message) ?? new Map<string, readonly AvailableMessageAction[]>();
    const cached = slices.get(key);
    if (cached !== undefined) return cached;
    const entry = includeEntryActions ? messageActionMessage(message, displayed.role) : undefined;
    const result = actions.flatMap((action) => action.target === "display"
      ? availableDisplayedMessageActions([action], { ...context, message: snapshot })
      : entry === undefined ? [] : availableMessageActions([action], { ...context, message: entry }));
    slices.set(key, result);
    this.messages.set(message, slices);
    return result;
  }
}

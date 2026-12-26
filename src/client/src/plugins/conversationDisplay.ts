import type { ConversationDisplayEntry, ConversationDisplayV1, PluginCapability, PluginCapabilityProvision } from "../../../plugin-api";
import type { AppState } from "../appState";
import { selectedMachineId } from "../controllers/types";

const token: PluginCapability<ConversationDisplayV1, 1> = {
  pluginId: "pi-web", id: "conversation-display", version: 1,
  parse(value) {
    if (!isDisplay(value)) throw new Error("Conversation display v1 is unavailable");
    return value;
  },
};

function isDisplay(value: unknown): value is ConversationDisplayV1 {
  return typeof value === "object" && value !== null && "read" in value && typeof value.read === "function";
}

/** Selection is checked on every read; retained contexts never follow the user to a new chat. */
export function conversationDisplay(getState: () => Pick<AppState, "selectedMachine" | "selectedSession" | "extensionDisplay">): PluginCapabilityProvision<ConversationDisplayV1, 1> {
  let source: readonly ConversationDisplayEntry[] | undefined;
  let snapshot: readonly ConversationDisplayEntry[] = [];
  const value: ConversationDisplayV1 = {
    read({ machineId, sessionId }) {
      const state = getState();
      if (machineId !== selectedMachineId(state) || sessionId !== state.selectedSession?.id || state.selectedSession.archived === true) return [];
      if (source !== state.extensionDisplay) {
        source = state.extensionDisplay;
        snapshot = Object.freeze(source.map(({ key, placement, text }) => Object.freeze({ key, placement, text })));
      }
      return snapshot;
    },
  };
  return { capability: token, value: Object.freeze(value) };
}

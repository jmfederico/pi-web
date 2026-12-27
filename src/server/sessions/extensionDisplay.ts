import { stripVTControlCharacters } from "node:util";
import type { ExtensionUIContext } from "../../piSdk.js";
import type { ConversationDisplayEntry } from "../../shared/apiTypes.js";

/** Each change replaces the whole conversation display, so bound its size. */
export function createExtensionDisplay(isCurrent: () => boolean, changed: (entries: ConversationDisplayEntry[]) => void) {
  const entries = new Map<string, ConversationDisplayEntry>();

  function update(key: string, placement: ConversationDisplayEntry["placement"], value = ""): void {
    // Keys are sent in every snapshot too. Truncating could merge distinct entries.
    if (!isCurrent() || key.length > 256) return;
    const id = `${placement === "status" ? "status" : "widget"}:${key}`;
    const text = stripVTControlCharacters(value).slice(0, 2048);
    const previous = entries.get(id);
    if (!text.trim()) {
      if (!entries.delete(id)) return;
    } else {
      if (previous?.placement === placement && previous.text === text) return;
      if (previous === undefined && entries.size >= 16) return;
      entries.set(id, { key, placement, text });
    }
    changed([...entries.values()]);
  }

  function clear(): void {
    if (entries.size === 0) return;
    entries.clear();
    changed([]);
  }

  const setStatus: ExtensionUIContext["setStatus"] = (key, text) => { update(key, "status", text); };
  const setWidget: ExtensionUIContext["setWidget"] = (key, content, options) => {
    // Validate JavaScript callers before replacing a widget in the shared snapshot.
    const { placement = "aboveEditor" } = options ?? {};
    if (!["aboveEditor", "belowEditor"].includes(placement)) {
      throw new TypeError("setWidget placement must be aboveEditor or belowEditor");
    }
    // Component factories require a TUI. Never invoke them in the daemon.
    update(key, placement, Array.isArray(content) ? content.join("\n") : undefined);
  };
  return { setStatus, setWidget, clear, snapshot: () => entries.size > 0 ? { extensionDisplay: [...entries.values()] } : {} };
}

import { stripVTControlCharacters } from "node:util";
import type { ExtensionUIContext } from "../../piSdk.js";
import type { SessionStatus } from "../../shared/apiTypes.js";

type Entry = NonNullable<SessionStatus["extensionDisplay"]>[number];

/** Bound the live display because it travels with every session status. */
export function createExtensionDisplay(changed: () => void) {
  const entries = new Map<string, Entry>();
  let scheduled = false;

  function update(key: string, placement: Entry["placement"], value = ""): void {
    if (key.length > 256) return;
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
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      changed();
    });
  }

  const setStatus: ExtensionUIContext["setStatus"] = (key, text) => { update(key, "status", text); };
  const setWidget: ExtensionUIContext["setWidget"] = (key, content, options) => {
    // Component factories require a TUI. Never invoke them in the daemon.
    update(key, options?.placement ?? "aboveEditor", Array.isArray(content) ? content.join("\n") : undefined);
  };
  return { setStatus, setWidget, snapshot: () => entries.size > 0 ? { extensionDisplay: [...entries.values()] } : {} };
}

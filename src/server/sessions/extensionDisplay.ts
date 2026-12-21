import { stripVTControlCharacters } from "node:util";
import type { ExtensionUIContext } from "../../piSdk.js";
import type { SessionStatus } from "../../shared/apiTypes.js";

type Entry = NonNullable<SessionStatus["extensionDisplay"]>[number];

/** One UI binding. Bound the snapshot because it travels with every status update. */
export class ExtensionDisplay {
  private readonly entries = new Map<string, Entry>();
  private scheduled = false;

  constructor(private readonly changed: () => void) {}

  snapshot(): Pick<SessionStatus, "extensionDisplay"> {
    return this.entries.size === 0 ? {} : { extensionDisplay: [...this.entries.values()] };
  }

  readonly setStatus: ExtensionUIContext["setStatus"] = (key, text) => {
    this.update(key, "status", text);
  };

  readonly setWidget: ExtensionUIContext["setWidget"] = (key, content, options) => {
    // Component factories require a TUI. Never invoke them in the daemon.
    this.update(key, options?.placement ?? "aboveEditor", Array.isArray(content) ? content.join("\n") : undefined);
  };

  private update(key: string, placement: Entry["placement"], value: string | undefined): void {
    if (key.length > 256) return;
    const id = `${placement === "status" ? "status" : "widget"}:${key}`;
    const text = value === undefined ? "" : stripVTControlCharacters(value).slice(0, 2048);
    if (!text.trim()) {
      if (!this.entries.delete(id)) return;
    } else {
      const previous = this.entries.get(id);
      if (previous?.placement === placement && previous.text === text) return;
      if (previous === undefined && this.entries.size >= 16) return;
      this.entries.set(id, { key, placement, text });
    }
    if (this.scheduled) return;
    this.scheduled = true;
    queueMicrotask(() => {
      this.scheduled = false;
      this.changed();
    });
  }
}

import type { ComposerRegionContribution, ConversationDisplayEntry, ConversationDisplayV1, PiWebPluginV5, PluginCapability } from "@jmfederico/pi-web/plugin-api";

const display: PluginCapability<ConversationDisplayV1, 1> = {
  pluginId: "pi-web", id: "conversation-display", version: 1,
  parse(value) {
    if (!isDisplay(value)) throw new Error("Conversation display v1 is unavailable");
    return value;
  },
};

function isDisplay(value: unknown): value is ConversationDisplayV1 {
  return typeof value === "object" && value !== null && "read" in value && typeof value.read === "function";
}

export default {
  apiVersion: 5,
  name: "Extension display",
  requires: [display],
  activate({ html }) {
    let source: ConversationDisplayV1;
    function renderEntry({ placement, text }: ConversationDisplayEntry) {
      if (placement === "status") return html`<span role="status" dir="auto">${text}</span>`;
      const [first, ...rest] = text.trim().split("\n");
      return rest.length === 0 ? html`<div dir="auto">${first}</div>` : html`
        <details><summary dir="auto">${first}</summary><div dir="auto">${rest.join("\n")}</div></details>`;
    }
    function region(placement: ComposerRegionContribution["placement"]): ComposerRegionContribution {
      return {
        id: placement, placement,
        render(context, repeat) {
          const entries = source.read(context).filter((entry) =>
            placement === "below" ? entry.placement === "belowEditor" : entry.placement !== "belowEditor");
          if (entries.length === 0) return undefined;
          return html`<div class="pi-extension-display" data-placement=${placement}>${repeat(entries,
            (entry) => `${entry.placement}:${entry.key}`, renderEntry)}</div>`;
        },
      };
    }
    return {
      start({ capabilities }) { source = capabilities.resolve(display); },
      contributions: {
        composerRegions: [region("above"), region("below")],
        stylesheets: [{ id: "display", url: new URL("./display.css", import.meta.url).href }],
      },
    };
  },
} satisfies PiWebPluginV5;

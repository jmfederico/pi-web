import type { PiWebPluginV5 } from "@jmfederico/pi-web/plugin-api";

const marker = "relay-beta.v1";

export default {
  apiVersion: 5,
  name: "Single-session Relay (beta)",
  requires: [{
    pluginId: "pi-web", id: "transcript-rendering", version: 1,
    parse(value: unknown) {
      if (typeof value !== "object" || value === null) throw new Error("Transcript rendering unavailable");
      return value;
    },
  }],
  activate({ html }) {
    function relayMarker(details: unknown) {
      if (typeof details !== "object" || details === null
        || !("kind" in details) || details.kind !== marker
        || !("phase" in details) || !["active", "complete", "blocked"].some((phase) => phase === details.phase)
        || !("name" in details) || typeof details.name !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(details.name)
        || !("leg" in details) || typeof details.leg !== "number" || !Number.isSafeInteger(details.leg) || details.leg < 1) return undefined;

      const rule = html`<span style="flex:1;min-width:12px;border-top:1px solid var(--pi-accent-border)"></span>`;
      return html`
        <div style="display:flex;align-items:center;gap:12px;padding-block:8px;color:var(--pi-text)">
          ${rule}
          <span style="min-width:0;text-align:center;overflow-wrap:anywhere">
            ${details.phase === "active"
              ? html`<strong style="white-space:nowrap">Leg ${details.leg}</strong> · <bdi>${details.name}</bdi>`
              : html`<strong>${details.phase === "complete" ? "Relay complete" : "Relay needs help"}</strong>`}
          </span>
          ${rule}
        </div>
      `;
    }

    return {
      contributions: {
        transcriptRenderers: [{
          id: "relay-start", target: "custom-message", customType: marker,
          render: ({ entry }) => relayMarker(entry.details),
        }, {
          id: "relay-handoff", target: "tool",
          resolve(toolName, next) {
            if (toolName !== "relay_checkpoint") return next();
            return {
              placement: "standalone",
              render: ({ entry }) => entry.status === "success" ? relayMarker(entry.details) : undefined,
            };
          },
        }],
      },
    };
  },
} satisfies PiWebPluginV5;

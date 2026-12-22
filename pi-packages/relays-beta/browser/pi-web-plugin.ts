import type { MarkdownRenderingCapability, PiWebPluginV5 } from "@jmfederico/pi-web/plugin-api";
import { relayNameFromSession, relayNamePattern, relayPanelId, relayQueryKey } from "./sessionLink.js";
import { createRelayPanel, markdownCapability } from "./relayPanel.js";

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
  }, markdownCapability],
  activate(context) {
    const { html, runtimePluginId } = context;
    const labels = context.localization?.registerMessages("session-label", {
      relay: { message: "Relay", description: "Session-list link to the active Relay" },
      open: { message: "Open active Relay", description: "Accessible name of the session-list link" },
    });
    let markdown: MarkdownRenderingCapability | undefined;
    function relayMarker(details: unknown, content: unknown, machineId: string) {
      if (typeof details !== "object" || details === null
        || !("kind" in details) || details.kind !== marker
        || !("phase" in details) || !["active", "complete", "blocked"].some((phase) => phase === details.phase)
        || !("name" in details) || typeof details.name !== "string" || !relayNamePattern.test(details.name)
        || !("leg" in details) || typeof details.leg !== "number" || !Number.isSafeInteger(details.leg) || details.leg < 1) return undefined;

      if (details.phase !== "active" && typeof content !== "string") return undefined;
      const rule = html`<span style="flex:1;min-width:12px;border-top:1px solid var(--pi-accent-border)"></span>`;
      const report = details.phase === "active" || typeof content !== "string" ? null
        : markdown?.render({ machineId, text: content, allowManualPreview: true })
          ?? html`<div style="white-space:pre-wrap;overflow-wrap:anywhere;color:var(--pi-text)">${content}</div>`;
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
        ${report}
      `;
    }

    return {
      start({ capabilities }) { markdown = capabilities.resolve(markdownCapability); },
      contributions: {
        workspacePanels: [createRelayPanel(context, () => markdown)],
        sessionLabels: [{
          id: "session.relay",
          items(row) {
            const name = relayNameFromSession(row.session);
            if (row.session.archived || name === undefined) return [];
            return [{ type: "render", render: () => html`
              <button type="button" title=${name} aria-label=${labels?.t("open", {}) ?? "Open active Relay"}
                style="border:0; padding:0; background:transparent; color:var(--pi-accent); font:inherit; cursor:pointer"
                @click=${() => row.navigate({
                  machineId: row.machine.id, projectId: row.workspace.projectId, workspaceId: row.workspace.id, sessionId: row.session.id,
                  view: "workspace", tool: `${runtimePluginId}:${relayPanelId}`, query: { [relayQueryKey]: name },
                }, { mode: "patch" })}>${labels?.t("relay", {}) ?? "Relay"}</button>` }];
          },
        }],
        transcriptRenderers: [{
          id: "relay-start", target: "custom-message", customType: marker,
          render: ({ entry, scope }) => relayMarker(entry.details, entry.content, scope.machineId),
        }],
      },
    };
  },
} satisfies PiWebPluginV5;

import type { StylesheetIntegrationCapabilityV1, PiWebPluginV6, PluginCapability } from "@jmfederico/pi-web/plugin-api";
import { createRelaysContent, relayText, relayValue } from "./relaysLocalization.js";
import { RELAYS_ROOT } from "./relayDiscovery.js";
import { relayIdentityFromMetadata } from "./relayIdentity.js";
import { defineRelaysPanelElement, RELAY_SELECTION_QUERY_KEY } from "./relaysPanelElement.js";

const stylesheetIntegrationCapability: PluginCapability<StylesheetIntegrationCapabilityV1, 1> = {
  pluginId: "pi-web", id: "stylesheet-integration", version: 1,
  parse(value) {
    if (!isStylesheetIntegration(value)) {
      throw new Error("Stylesheet integration capability v1 requires registerRoot and createController");
    }
    return value;
  },
};

function isStylesheetIntegration(value: unknown): value is StylesheetIntegrationCapabilityV1 {
  return typeof value === "object" && value !== null
    && "registerRoot" in value && typeof value.registerRoot === "function"
    && "createController" in value && typeof value.createController === "function"
    && "subscribe" in value && typeof value.subscribe === "function";
}

const plugin = {
  apiVersion: 6,
  name: "Relays",
  requires: [stylesheetIntegrationCapability],
  activate: ({ runtimePluginId, html, svg, localization }) => {
    defineRelaysPanelElement();
    const content = createRelaysContent(localization);
    let stylesheetIntegration: StylesheetIntegrationCapabilityV1 | undefined;

    return {
      start: ({ capabilities }) => {
        stylesheetIntegration = capabilities.resolve(stylesheetIntegrationCapability);
      },
      contributions: {
        actions: [
          {
            id: "workspace.open-relays",
            get title() { return relayText(content, "openRelays"); },
            get description() { return relayText(content, "openDescription", { path: relayValue(content, RELAYS_ROOT) }); },
            get group() { return relayText(content, "workspace"); },
            enabled: (context) => context.state.selectedWorkspace !== undefined,
            run: (context) => {
              if (context.state.selectedWorkspace === undefined) return undefined;
              return context.helpers.selection.selectWorkspaceTool(`${runtimePluginId}:workspace.relays`);
            },
          },
        ],
        sessionLabels: [
          {
            id: "session.relay",
            items: (context) => {
              const identity = relayIdentityFromMetadata(context.session.metadata);
              if (identity === undefined) return [];
              return [{
                type: "render",
                render: () => html`
                  <button
                    type="button"
                    style="border:0; padding:0; background:transparent; color:var(--pi-accent); font:inherit; text-align:start; overflow-wrap:anywhere; cursor:pointer"
                    title=${identity.packetPath}
                    aria-label=${relayText(content, "openRelay", { name: relayValue(content, identity.relayName), leg: relayValue(content, identity.leg) })}
                    @click=${() => context.helpers.navigate({
                      machineId: context.machine.id,
                      projectId: context.workspace.projectId,
                      workspaceId: context.workspace.id,
                      view: "workspace",
                      tool: `${runtimePluginId}:workspace.relays`,
                      query: { [RELAY_SELECTION_QUERY_KEY]: identity.packetPath },
                    }, { mode: "patch" })}
                  >${relayText(content, "relayLabel")}</button>
                `,
              }];
            },
          },
        ],
        workspacePanels: [
          {
            id: "workspace.relays",
            get title() { return relayText(content, "relays"); },
            icon: svg`
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M9 17H7A5 5 0 0 1 7 7h2"></path>
                <path d="M15 7h2a5 5 0 1 1 0 10h-2"></path>
                <line x1="8" y1="12" x2="16" y2="12"></line>
              </svg>
            `,
            order: 50,
            render: (context) => html`<pi-web-relays-panel .content=${content} .stylesheetIntegration=${stylesheetIntegration} .context=${context}></pi-web-relays-panel>`,
          },
        ],
      },
    };
  },
} satisfies PiWebPluginV6;

export default plugin;

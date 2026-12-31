import type { ListReorderCapabilityV1, PiWebPluginV6, PluginCapability, SidebarFocusTarget, StylesheetIntegrationCapabilityV1 } from "@jmfederico/pi-web/plugin-api";
import { defineStandardSidebar, focusStandardSidebar, visibleStandardSessionIds } from "./StandardSidebar.js";
import { standardSidebarMessages } from "./standardSidebar.messages.js";

const uiStyles: PluginCapability<StylesheetIntegrationCapabilityV1, 1> = {
  pluginId: "pi-web", id: "stylesheet-integration", version: 1,
  parse(value) {
    if (!isUiStyles(value)) throw new Error("Standard Sidebar requires stylesheet integration v1");
    return value;
  },
};

const listReorder: PluginCapability<ListReorderCapabilityV1, 1> = {
  pluginId: "pi-web", id: "list-reorder", version: 1,
  parse(value) {
    if (!isListReorder(value)) throw new Error("Standard Sidebar requires list reorder v1");
    return value;
  },
};

function isListReorder(value: unknown): value is ListReorderCapabilityV1 {
  return typeof value === "object" && value !== null && "createController" in value && typeof value.createController === "function";
}

function isUiStyles(value: unknown): value is StylesheetIntegrationCapabilityV1 {
  return typeof value === "object" && value !== null
    && "registerRoot" in value && typeof value.registerRoot === "function"
    && "createController" in value && typeof value.createController === "function"
    && "subscribe" in value && typeof value.subscribe === "function";
}

export default {
  apiVersion: 6,
  name: "Standard Sidebar",
  requires: [uiStyles, listReorder],
  activate({ html, localization }) {
    const messages = standardSidebarMessages(localization);
    defineStandardSidebar();
    const collapsed = new Set<SidebarFocusTarget>();
    let styles: StylesheetIntegrationCapabilityV1 | undefined;
    let reorder: ListReorderCapabilityV1 | undefined;
    return {
      start({ capabilities }) {
        styles = capabilities.resolve(uiStyles);
        reorder = capabilities.resolve(listReorder);
      },
      contributions: {
        sidebarPanels: [{
          id: "standard",
          get title() { return messages.t("panelTitle"); },
          icon: html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="4.5" width="16" height="15" rx="2"/><path d="M4 10h16M4 15h16m-12-8h6"/></svg>`,
          focus: focusStandardSidebar,
          visibleSessionIds: visibleStandardSessionIds,
          render(context) {
            return html`<pi-web-bundled-standard-sidebar .context=${context} .localization=${localization} .messages=${messages} .uiStyles=${styles} .listReorder=${reorder} .collapsed=${collapsed}></pi-web-bundled-standard-sidebar>`;
          },
        }],
      },
    };
  },
} satisfies PiWebPluginV6;

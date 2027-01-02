import type { ListReorderCapabilityV1, PiWebPluginV6, PluginCapability, StylesheetIntegrationCapabilityV1 } from "@jmfederico/pi-web/plugin-api";
import { defineProjectTree, focusProjectTree, visibleProjectTreeSessionIds } from "./ProjectTree.js";
import { projectTreeMessages } from "./projectTree.messages.js";
import { treeIcon } from "./treeIcons.js";

const uiStyles: PluginCapability<StylesheetIntegrationCapabilityV1, 1> = {
  pluginId: "pi-web", id: "stylesheet-integration", version: 1,
  parse(value) {
    if (!isUiStyles(value)) throw new Error("Project Tree requires stylesheet integration v1");
    return value;
  },
};

const listReorder: PluginCapability<ListReorderCapabilityV1, 1> = {
  pluginId: "pi-web", id: "list-reorder", version: 1,
  parse(value) {
    if (!isListReorder(value)) throw new Error("Project Tree requires list reorder v1");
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
  name: "Project Tree (beta)",
  requires: [uiStyles, listReorder],
  activate({ html, localization }) {
    const messages = projectTreeMessages(localization);
    defineProjectTree();
    let styles: StylesheetIntegrationCapabilityV1 | undefined;
    let reorder: ListReorderCapabilityV1 | undefined;
    return {
      start({ capabilities }) {
        styles = capabilities.resolve(uiStyles);
        reorder = capabilities.resolve(listReorder);
      },
      contributions: {
        sidebarPanels: [{
          id: "tree",
          get title() { return messages.t("panelTitle"); },
          icon: treeIcon("tree"),
          focus: focusProjectTree,
          deferArchivedSessions: true,
          visibleSessionIds: visibleProjectTreeSessionIds,
          render(context) {
            return html`<pi-web-project-tree .context=${context} .localization=${localization} .messages=${messages} .uiStyles=${styles} .listReorder=${reorder}></pi-web-project-tree>`;
          },
        }],
      },
    };
  },
} satisfies PiWebPluginV6;

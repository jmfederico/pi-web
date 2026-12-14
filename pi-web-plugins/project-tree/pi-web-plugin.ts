import type { PiWebPluginV5, PluginCapability, StylesheetIntegrationCapabilityV1 } from "@jmfederico/pi-web/plugin-api";
import { defineProjectTree, focusProjectTree } from "./ProjectTree.js";
import { projectTreeMessages } from "./projectTree.messages.js";
import { treeIcon } from "./treeIcons.js";

const uiStyles: PluginCapability<StylesheetIntegrationCapabilityV1, 1> = {
  pluginId: "pi-web", id: "stylesheet-integration", version: 1,
  parse(value) {
    if (!isUiStyles(value)) throw new Error("Project Tree requires stylesheet integration v1");
    return value;
  },
};

function isUiStyles(value: unknown): value is StylesheetIntegrationCapabilityV1 {
  return typeof value === "object" && value !== null
    && "registerRoot" in value && typeof value.registerRoot === "function"
    && "createController" in value && typeof value.createController === "function"
    && "subscribe" in value && typeof value.subscribe === "function";
}

export default {
  apiVersion: 5,
  name: "Project Tree",
  requires: [uiStyles],
  activate({ html, localization }) {
    if (localization === undefined) throw new Error("Project Tree requires a localization-capable PI WEB host");
    const messages = projectTreeMessages(localization);
    defineProjectTree();
    let styles: StylesheetIntegrationCapabilityV1 | undefined;
    return {
      start({ capabilities }) { styles = capabilities.resolve(uiStyles); },
      contributions: {
        sidebarPanels: [{
          id: "tree",
          get title() { return messages.t("projectTree"); },
          icon: treeIcon("tree"),
          focus: focusProjectTree,
          render(context) {
            return html`<pi-web-project-tree .context=${context} .localization=${localization} .messages=${messages} .uiStyles=${styles}></pi-web-project-tree>`;
          },
        }],
      },
    };
  },
} satisfies PiWebPluginV5;

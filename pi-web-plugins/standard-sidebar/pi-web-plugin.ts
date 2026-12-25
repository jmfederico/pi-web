import type { PiWebPluginV5 } from "@jmfederico/pi-web/plugin-api";
import { defineStandardSidebar, focusStandardSidebar } from "./StandardSidebar.js";
import { standardSidebarMessages } from "./standardSidebar.messages.js";

export default {
  apiVersion: 5,
  name: "Standard Sidebar",
  activate({ html, localization }) {
    if (localization === undefined) throw new Error("Standard Sidebar requires a localization-capable PI WEB host");
    const messages = standardSidebarMessages(localization);
    defineStandardSidebar();
    return {
      contributions: {
        sidebarPanels: [{
          id: "sidebar.standard",
          get title() { return messages.t("standardSidebar"); },
          icon: html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="4.5" width="16" height="15" rx="2"/><path d="M4 10h16M4 15h16m-12-8h6"/></svg>`,
          render(context) {
            if (context.navigationLists === undefined) throw new Error("Standard Sidebar requires the host navigation widgets");
            return html`<pi-web-standard-sidebar .context=${context} .localization=${localization} .messages=${messages}></pi-web-standard-sidebar>`;
          },
          focus: focusStandardSidebar,
        }],
      },
    };
  },
} satisfies PiWebPluginV5;

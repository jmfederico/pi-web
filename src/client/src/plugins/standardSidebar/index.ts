import { html } from "lit";
import type { PiWebPlugin } from "../types";
import type { SidebarNavigationLists } from "./navigationLists";
import { defineStandardSidebar, focusStandardSidebar } from "./StandardSidebar";
import { standardSidebarMessages } from "./standardSidebar.messages";

/** The host's own navigation, and the fallback when no other panel is available. Uses private list widgets. */
export function createStandardSidebarPlugin(navigationLists: () => SidebarNavigationLists): PiWebPlugin {
  return {
    apiVersion: 6,
    name: "Standard Sidebar",
    activate({ localization }) {
      if (localization === undefined) throw new Error("Standard Sidebar requires host localization");
      const messages = standardSidebarMessages(localization);
      defineStandardSidebar();
      return {
        contributions: {
          sidebarPanels: [{
            id: "sidebar.standard",
            get title() { return messages.t("standardSidebar"); },
            icon: html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="4.5" width="16" height="15" rx="2"/><path d="M4 10h16M4 15h16m-12-8h6"/></svg>`,
            render: ({ state }) => html`<pi-web-standard-sidebar .lists=${navigationLists()} .hasSession=${state.selectedSession !== undefined}
              .localization=${localization} .messages=${messages}></pi-web-standard-sidebar>`,
            focus: focusStandardSidebar,
          }],
        },
      };
    },
  };
}

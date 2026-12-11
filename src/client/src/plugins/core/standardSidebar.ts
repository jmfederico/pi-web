import { html } from "lit";
import type { SidebarPanelContribution } from "../../../../plugin-api";
import { appShellMessages } from "../../appShellMessages";

const STANDARD_SIDEBAR_LOCAL_ID = "sidebar.standard";
export const STANDARD_SIDEBAR_PANEL_ID = `core:${STANDARD_SIDEBAR_LOCAL_ID}`;

// Standard keeps its existing app-owned navigation view and controllers. It
// enters the sidebar through exactly the same contribution as other bodies.
export function createStandardSidebarPanel(render: SidebarPanelContribution["render"]): SidebarPanelContribution {
  return {
    id: STANDARD_SIDEBAR_LOCAL_ID,
    get title() { return appShellMessages.t("standardSidebar"); },
    icon: html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="4.5" width="16" height="15" rx="2"/><path d="M4 10h16M4 15h16m-12-8h6"/></svg>`,
    render,
  };
}

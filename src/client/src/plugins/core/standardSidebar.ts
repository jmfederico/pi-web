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
    render,
  };
}

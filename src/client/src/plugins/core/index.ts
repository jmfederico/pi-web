import type { SidebarPanelContribution } from "../../../../plugin-api";
import type { PiWebPlugin } from "../types";
import type { ChatSessionWarningRow } from "../../components/chat/SessionWarnings";
import { createCoreActions } from "./actions";
import { createCoreMessageActions } from "./messageActions";
import { createCoreNoticesPanel } from "./notices";
import { createStandardSidebarPanel } from "./standardSidebar";

export function createCorePlugin(
  getApplicationNotices?: () => readonly ChatSessionWarningRow[],
  renderStandardSidebar?: SidebarPanelContribution["render"],
): PiWebPlugin {
  return {
    apiVersion: 5,
    name: "PI WEB Core",
    activate: () => ({
      contributions: {
        actions: createCoreActions(),
        messageActions: createCoreMessageActions(),
        applicationPanels: [createCoreNoticesPanel(getApplicationNotices)],
        ...(renderStandardSidebar === undefined ? {} : { sidebarPanels: [createStandardSidebarPanel(renderStandardSidebar)] }),
      },
    }),
  };
}

export const corePlugin = createCorePlugin();

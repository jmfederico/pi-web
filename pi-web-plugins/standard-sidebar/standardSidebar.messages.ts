import type { MessageDefinition, PluginLocalization } from "@jmfederico/pi-web/plugin-api";

type SidebarMessageKey = "standardSidebar" | "projects" | "workspaces";

const definitions: Record<SidebarMessageKey, MessageDefinition<Record<string, never>>> = {
  standardSidebar: { message: "Standard", description: "Name of the sidebar panel with projects, workspaces, and sessions" },
  projects: { message: "Projects", description: "Navigation section name for resizing" },
  workspaces: { message: "Workspaces", description: "Navigation section name for resizing" },
};

export default definitions;

export function standardSidebarMessages(localization: PluginLocalization) {
  return localization.registerMessages("sidebar", definitions);
}

export type StandardSidebarMessages = ReturnType<typeof standardSidebarMessages>;

import type { PluginLocalization } from "@jmfederico/pi-web/plugin-api";

export function standardSidebarMessages(localization: PluginLocalization) {
  const { message } = localization;
  return localization.registerMessages("sidebar", {
    standardSidebar: message("Standard", "Name of the sidebar panel with projects, workspaces, and sessions"),
    projects: message("Projects", "Navigation section name for resizing"),
    workspaces: message("Workspaces", "Navigation section name for resizing"),
  });
}

export type StandardSidebarMessages = ReturnType<typeof standardSidebarMessages>;

const STORAGE_KEY = "pi-web.sidebar-panel";
export const STANDARD_SIDEBAR_PLUGIN_ID = "pi-web.standard-sidebar";
export const STANDARD_SIDEBAR_PANEL_ID = `${STANDARD_SIDEBAR_PLUGIN_ID}:sidebar.standard`;

export function readSidebarPanelPreference(): string | undefined {
  try {
    const panel = window.localStorage.getItem(STORAGE_KEY);
    return panel === "core:sidebar.standard" ? STANDARD_SIDEBAR_PANEL_ID : panel ?? undefined;
  } catch {
    return undefined;
  }
}

export function writeSidebarPanelPreference(id: string): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, id);
  } catch {
    // The change still applies to the current app if storage is unavailable.
  }
}

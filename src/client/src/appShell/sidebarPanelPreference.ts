const STORAGE_KEY = "pi-web.sidebar-panel";

export function readSidebarPanelPreference(): string | undefined {
  try {
    return window.localStorage.getItem(STORAGE_KEY) ?? undefined;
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

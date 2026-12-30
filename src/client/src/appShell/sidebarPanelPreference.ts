import { machineScopedManifestPluginId } from "../../../shared/machinePluginIds";

const STORAGE_KEY = "pi-web.sidebar-panel";
const DEFAULT_PLUGIN_ID = "standard-sidebar";
const DEFAULT_PANEL_ID = `${DEFAULT_PLUGIN_ID}:standard`;

export function sidebarPanelsInPreferenceOrder<Panel extends { id: string }>(
  panels: readonly Panel[], machineId: string, preferred: string | undefined,
): Panel[] {
  const scopedDefault = machineScopedManifestPluginId(machineId, DEFAULT_PLUGIN_ID) + ":standard";
  const priority = (panel: Panel): number => panel.id === preferred ? 0
    : panel.id === DEFAULT_PANEL_ID ? 1 : panel.id === scopedDefault ? 2 : 3;
  return [...panels].sort((a, b) => priority(a) - priority(b));
}

export function readSidebarPanelPreference(): string | undefined {
  try {
    const panel = window.localStorage.getItem(STORAGE_KEY);
    return panel === "core:sidebar.standard" || panel === "pi-web.standard-sidebar:sidebar.standard"
      ? DEFAULT_PANEL_ID : panel ?? undefined;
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

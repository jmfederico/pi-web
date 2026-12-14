export type ResizableSection = "projects" | "workspaces";
type SectionHeights = Partial<Record<ResizableSection, number | undefined>>;

export const MIN_SECTION_HEIGHT = 44;
const STORAGE_KEY = "pi-web:standard-sidebar:section-heights:v1";
const LEGACY_STORAGE_KEY = "pi-web:navigation-section-sizes:v1";

export function normalizeHeight(height: number): number {
  return Math.max(MIN_SECTION_HEIGHT, Math.round(height));
}

export function readSectionHeights(): SectionHeights {
  try {
    const storage = window.localStorage;
    const raw = storage.getItem(STORAGE_KEY) ?? storage.getItem(LEGACY_STORAGE_KEY);
    if (raw === null) return {};
    const value: unknown = JSON.parse(raw);
    if (!isRecord(value) || value["version"] !== 1) return {};
    const heights: SectionHeights = {};
    for (const section of ["projects", "workspaces"] as const) {
      const height = value[section];
      if (typeof height === "number" && Number.isFinite(height)) heights[section] = normalizeHeight(height);
    }
    return heights;
  } catch {
    // Missing storage access or an invalid preference is equivalent to default sizing.
    return {};
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function saveSectionHeights(heights: SectionHeights): void {
  try {
    // An empty record remembers a reset without reviving or deleting legacy preferences.
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ version: 1, ...heights }));
  } catch {
    // Storage restrictions must not prevent resizing in this tab.
  }
}

export const NAVIGATION_SECTION_MIN_HEIGHT = 44;

export function navigationSectionHeightFromDrag(startHeight: number, startClientY: number, currentClientY: number): number {
  return clampHeight(startHeight + currentClientY - startClientY);
}

export function navigationSectionHeightFromKeyboard(currentHeight: number, key: string, options: { largeStep?: boolean } = {}): number | undefined {
  if (key === "Home") return NAVIGATION_SECTION_MIN_HEIGHT;
  const step = options.largeStep === true ? 72 : 24;
  if (key === "ArrowUp") return clampHeight(currentHeight - step);
  if (key === "ArrowDown") return clampHeight(currentHeight + step);
  return undefined;
}

function clampHeight(height: number): number {
  return Number.isFinite(height) ? Math.max(NAVIGATION_SECTION_MIN_HEIGHT, Math.round(height)) : NAVIGATION_SECTION_MIN_HEIGHT;
}

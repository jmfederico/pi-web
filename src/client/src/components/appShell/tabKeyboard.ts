import { localization } from "../../localization/browser";

function tabButtons(strip: HTMLElement): HTMLButtonElement[] {
  return [...strip.querySelectorAll<HTMLButtonElement>("button[aria-pressed]:not([disabled])")];
}

export function focusCurrentTab(strip: HTMLElement): void {
  const tabs = tabButtons(strip);
  const current = tabs.find((tab) => tab.getAttribute("aria-pressed") === "true");
  (current ?? tabs[0] ?? strip.querySelector<HTMLButtonElement>("[data-navigation-trigger]"))?.focus();
}

export function moveTabFocus(event: KeyboardEvent): void {
  if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
  if (!(event.currentTarget instanceof HTMLElement) || !(event.target instanceof HTMLButtonElement)) return;
  const tabs = tabButtons(event.currentTarget);
  const index = tabs.indexOf(event.target);
  if (index < 0) return;
  event.preventDefault();
  const step = (event.key === "ArrowRight") === (localization.direction === "ltr") ? 1 : -1;
  tabs[(index + step + tabs.length) % tabs.length]?.focus();
}

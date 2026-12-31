// @vitest-environment happy-dom

import { afterEach, expect, it, vi } from "vitest";
import { writeClipboardText } from "../clipboard";
import { installPopoverFake } from "./anchoredPopup.testSupport";
import { MachineList } from "./MachineList";

vi.mock("../clipboard", () => ({ writeClipboardText: vi.fn().mockResolvedValue(true) }));
installPopoverFake();

afterEach(() => {
  document.body.replaceChildren();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.mocked(writeClipboardText).mockReset().mockResolvedValue(true);
});

const id = "opaque / ? identifier";
const date = "2026-06-09T00:00:00.000Z";

async function mount() {
  const list = new MachineList();
  list.machines = [{ id, name: "Local machine", kind: "local", createdAt: date, updatedAt: date }];
  list.onSelect = vi.fn();
  document.body.append(list);
  await list.updateComplete;
  list.shadowRoot?.querySelector<HTMLButtonElement>(".action-menu-toggle")?.click();
  await list.updateComplete;
  return list;
}

it("copies the machine ID without displaying it, closing the menu or selecting the row", async () => {
  const list = await mount();
  const panel = list.shadowRoot?.querySelector(".action-menu-panel");
  expect(panel).not.toBeNull();
  expect(panel?.textContent).not.toContain(id);
  const copy = panel?.querySelector<HTMLButtonElement>("[data-id-detail] button");
  expect(copy?.textContent.trim()).toBe("Copy machine ID");
  expect(copy?.closest("[data-menu-group]")?.getAttribute("data-menu-group")).toBe("details");
  // Copy ID remains last, after path/label fields where present.
  expect([...panel?.querySelectorAll("button") ?? []].at(-1)).toBe(copy);
  copy?.click();
  await vi.waitFor(() => { expect(writeClipboardText).toHaveBeenCalledExactlyOnceWith(id); });
  await list.updateComplete;
  expect(list.shadowRoot?.querySelector(".action-menu-panel")).not.toBeNull();
  expect(copy?.getAttribute("aria-label")).toBe("Copied");
  expect(list.onSelect).not.toHaveBeenCalled();
});

it("keeps the menu available and reports a failed copy", async () => {
  vi.mocked(writeClipboardText).mockResolvedValue(false);
  const list = await mount();
  list.shadowRoot?.querySelector<HTMLButtonElement>("[data-id-detail] button")?.click();
  await vi.waitFor(() => { expect(list.shadowRoot?.querySelector('[data-id-detail] [role="alert"]')).not.toBeNull(); });
  expect(list.shadowRoot?.querySelector(".action-menu-panel")).not.toBeNull();
  vi.mocked(writeClipboardText).mockResolvedValue(true);
  list.shadowRoot?.querySelector<HTMLButtonElement>("[data-id-detail] button")?.click();
  await vi.waitFor(() => { expect(list.shadowRoot?.querySelector('[data-id-detail] [aria-label="Copied"]')).not.toBeNull(); });
  expect(list.shadowRoot?.querySelector('[data-id-detail] [role="alert"]')).toBeNull();
});

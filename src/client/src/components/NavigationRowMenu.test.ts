// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { trustApi, type Workspace } from "../api";
import { writeClipboardText } from "../clipboard";

vi.mock("../clipboard", () => ({ writeClipboardText: vi.fn() }));
import { NavigationRowMenu, type NavigationRowMenuModel } from "./NavigationRowMenu";
import { NavigationMenuTrust } from "./navigationMenuTrust";

const workspace: Workspace = { id: "target", projectId: "project", path: "/repo/target", label: "Target", isMain: false, effectiveConfig: {} };
const providerWorkspace: Workspace = { ...workspace, removal: {
  actionLabel: "Disconnect view", confirmation: "Disconnect this view without deleting files?", precondition: "removal-v1",
} };

beforeEach(() => {
  vi.spyOn(trustApi, "workspaceTrust").mockResolvedValue({ path: workspace.path, trusted: false, decision: false });
});
afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.mocked(writeClipboardText).mockReset();
});

it("exposes removal output while pending and keeps it available alongside retry after failure", async () => {
  const remove = vi.fn();
  const viewRemovalOutput = vi.fn();
  const model: NavigationRowMenuModel = {
    kind: "workspace", workspace: providerWorkspace, machineId: "remote", label: workspace.label, labels: [],
    removals: new Map([[workspace.id, "removing"]]), remove, viewRemovalOutput,
  };
  const menu = await mountWorkspaceMenu(model);
  expect(removalAction(menu)?.disabled).toBe(true);
  removalAction(menu)?.click();
  expect(remove).not.toHaveBeenCalled();

  menu.model = { ...model, removals: new Map([[workspace.id, "failed"]]) };
  await menu.updateComplete;
  const retry = removalAction(menu);
  expect(retry?.textContent.trim()).toBe("Disconnect view");
  expect(retry?.disabled).toBe(false);
  const output = [...(menu.shadowRoot?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find((button) => button.textContent.trim() === "View output");
  expect(output).toBeDefined();
  output?.click();
  retry?.click();
  expect(viewRemovalOutput).toHaveBeenCalledOnce();
  expect(remove).toHaveBeenCalledOnce();
});

it("leaves scoped trust available without rendering an empty actions group", async () => {
  const remove = vi.fn();
  const menu = await mountWorkspaceMenu({
    kind: "workspace", workspace: { ...workspace, isMain: true }, machineId: "remote", label: workspace.label,
    labels: [], removals: new Map(), remove,
  });
  await vi.waitFor(() => {
    const checkbox = menu.shadowRoot?.querySelector<HTMLInputElement>('input[type="checkbox"]');
    expect(checkbox?.disabled).toBe(false);
  });
  expect(trustApi.workspaceTrust).toHaveBeenCalledExactlyOnceWith(workspace.projectId, workspace.id, "remote");
  expect(menu.shadowRoot?.querySelector('[data-menu-group="actions"]')).toBeNull();
  expect(remove).not.toHaveBeenCalled();
});

it("copies the provider's label rather than its display decoration and keeps the action available after failure", async () => {
  vi.mocked(writeClipboardText).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  const menu = await mountWorkspaceMenu({
    kind: "workspace", workspace: { ...workspace, label: "Provider view" }, machineId: "remote",
    label: "Provider view · main", labels: [], removals: new Map(),
  });
  const copy = menu.shadowRoot?.querySelector<HTMLButtonElement>('button[aria-label="Copy workspace label"]');
  if (!copy) throw new Error("Missing workspace label copy action");
  copy.click();
  await vi.waitFor(() => { expect(menu.shadowRoot?.querySelector('[role="alert"]')).not.toBeNull(); });
  expect(copy.getAttribute("aria-label")).toBe("Copy workspace label");
  copy.click();
  await vi.waitFor(() => { expect(copy.getAttribute("aria-label")).toBe("Copied"); });
  expect(menu.shadowRoot?.querySelector('[role="alert"]')).toBeNull();
  expect(vi.mocked(writeClipboardText).mock.calls).toEqual([["Provider view"], ["Provider view"]]);
});

async function mountWorkspaceMenu(model: NavigationRowMenuModel): Promise<NavigationRowMenu> {
  const menu = new NavigationRowMenu();
  menu.trust = new NavigationMenuTrust(menu);
  menu.model = model;
  document.body.append(menu);
  await menu.updateComplete;
  return menu;
}

function removalAction(menu: NavigationRowMenu): HTMLButtonElement | null | undefined {
  return menu.shadowRoot?.querySelector<HTMLButtonElement>("button.danger");
}

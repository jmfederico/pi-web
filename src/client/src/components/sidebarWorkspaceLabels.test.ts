// @vitest-environment happy-dom
import { html, render } from "lit";
import { expect, it, vi } from "vitest";
import type { Workspace } from "../api";
import type { WorkspaceLabelItem } from "../plugins/types";
import { createSidebarWorkspaceLabelResolver } from "./sidebarWorkspaceLabels";

const workspace: Workspace = {
  projectId: "project", id: "worktree", path: "/remote/worktree", label: "Worktree", isMain: false, effectiveConfig: {},
};
const target = { projectId: workspace.projectId, workspaceId: workspace.id };

function setup(initial: readonly Workspace[] = []) {
  let workspaces = initial;
  let current = true;
  const loadWorkspaces = vi.fn(() => Promise.resolve([workspace]));
  const labelItems = vi.fn((row: Workspace): WorkspaceLabelItem[] => [
    { type: "link", text: row.path, href: "https://example.com/preview" },
    { type: "render", render: () => html`<button type="button">Details</button>` },
  ]);
  const resolve = createSidebarWorkspaceLabelResolver({
    machineId: "remote", isCurrent: () => current, currentWorkspaces: () => workspaces, loadWorkspaces, labelItems,
  });
  return {
    resolve, loadWorkspaces, labelItems,
    setWorkspaces: (next: readonly Workspace[]) => { workspaces = next; },
    deactivate: () => { current = false; },
  };
}

it("resolves a background workspace on the panel's machine and renders labels with its latest data", async () => {
  const { resolve, loadWorkspaces, labelItems, setWorkspaces } = setup([{ ...workspace, projectId: "another-project" }]);
  const { signal } = new AbortController();
  const labels = await resolve(target, { signal });
  expect(loadWorkspaces).toHaveBeenCalledExactlyOnceWith(target.projectId, "remote", { signal });
  expect(labelItems).not.toHaveBeenCalled();

  const container = document.createElement("div");
  render(labels(), container);
  expect(container.querySelector("a")?.getAttribute("href")).toBe("https://example.com/preview");
  expect(container.querySelector("a")?.textContent).toBe(workspace.path);
  expect(container.querySelector("button")).not.toBeNull();

  const refreshed = { ...workspace, path: "/remote/renamed" };
  setWorkspaces([refreshed]);
  render(labels(), container);
  expect(container.querySelector("a")?.textContent).toBe(refreshed.path);
});

it("reuses a loaded workspace and stops rendering once the signal is aborted", async () => {
  const { resolve, loadWorkspaces, labelItems } = setup([workspace]);
  const controller = new AbortController();
  const labels = await resolve(target, { signal: controller.signal });
  expect(loadWorkspaces).not.toHaveBeenCalled();
  expect(labels()).toHaveLength(2);
  controller.abort();
  expect(labels()).toEqual([]);
  await expect(resolve(target, { signal: controller.signal })).rejects.toMatchObject({ name: "AbortError" });
  expect(labelItems).toHaveBeenCalledOnce();
});

it("ignores a panel that becomes inactive during resolution and skips reads from an inactive panel", async () => {
  const { resolve, loadWorkspaces, labelItems, deactivate } = setup();
  const pending = resolve(target);
  deactivate();
  expect((await pending)()).toEqual([]);
  expect((await resolve(target))()).toEqual([]);
  expect(loadWorkspaces).toHaveBeenCalledOnce();
  expect(labelItems).not.toHaveBeenCalled();
});

it("rejects when the target workspace is unavailable", async () => {
  const { resolve, labelItems } = setup();
  await expect(resolve({ ...target, workspaceId: "missing" })).rejects.toThrow("Workspace for workspace labels is unavailable");
  expect(labelItems).not.toHaveBeenCalled();
});

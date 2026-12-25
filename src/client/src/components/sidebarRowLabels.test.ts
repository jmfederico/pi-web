// @vitest-environment happy-dom
import { html, render } from "lit";
import { expect, it, vi } from "vitest";
import type { PluginSessionSnapshot } from "../../../plugin-api";
import type { Workspace } from "../api";
import { createSidebarRowLabelResolver } from "./sidebarRowLabels";

const workspace: Workspace = {
  projectId: "project", id: "worktree", path: "/remote/worktree", label: "Worktree", isMain: false, effectiveConfig: {},
};
const target = { projectId: workspace.projectId, workspaceId: workspace.id };
const session: PluginSessionSnapshot = {
  id: "session", cwd: workspace.path, archived: false, archivedAt: null, pinned: false, runtime: "idle", created: null, modified: null,
};

function setup(initial: readonly Workspace[] = []) {
  let workspaces = initial;
  const mount = new AbortController();
  const loadWorkspaces = vi.fn(() => Promise.resolve([workspace]));
  const resolve = createSidebarRowLabelResolver({
    machineId: "remote", mount: mount.signal, currentWorkspaces: () => workspaces, loadWorkspaces,
    workspaceLabels: (row) => [html`<a href="https://example.com/preview">${row.path}</a>`],
    sessionLabels: (row, owner) => [html`<button type="button">${row.id} in ${owner.id}</button>`],
  });
  return { resolve, loadWorkspaces, mount, setWorkspaces: (next: readonly Workspace[]) => { workspaces = next; } };
}

it("looks up a background workspace on the panel's machine and renders labels with its latest data", async () => {
  const { resolve, loadWorkspaces, setWorkspaces } = setup([{ ...workspace, projectId: "another-project" }]);
  const labels = await resolve(target);
  expect(loadWorkspaces).toHaveBeenCalledExactlyOnceWith(target.projectId, "remote", expect.anything());

  const container = document.createElement("div");
  render([labels.workspace(), labels.session(session)], container);
  expect(container.querySelector("a")?.textContent).toBe(workspace.path);
  expect(container.querySelector("button")?.textContent).toBe("session in worktree");
  expect(labels.session({ ...session, cwd: "/elsewhere" })).toEqual([]);

  const refreshed = { ...workspace, path: "/remote/renamed" };
  setWorkspaces([refreshed]);
  render(labels.workspace(), container);
  expect(container.querySelector("a")?.textContent).toBe(refreshed.path);
});

it.each(["caller", "panel"] as const)("reuses a loaded workspace and renders nothing once the %s ends", async (owner) => {
  const { resolve, loadWorkspaces, mount } = setup([workspace]);
  const caller = new AbortController();
  const labels = await resolve(target, { signal: caller.signal });
  expect(loadWorkspaces).not.toHaveBeenCalled();
  expect(labels.workspace()).toHaveLength(1);
  (owner === "caller" ? caller : mount).abort();
  expect(labels.workspace()).toEqual([]);
  expect(labels.session(session)).toEqual([]);
  await expect(resolve(target, { signal: caller.signal })).rejects.toMatchObject({ name: "AbortError" });
});

it("rejects when the panel ends during the lookup or the workspace is unavailable", async () => {
  const { resolve, mount } = setup();
  await expect(resolve({ ...target, workspaceId: "missing" })).rejects.toMatchObject({ code: "unavailable" });
  const pending = resolve(target);
  mount.abort();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
});

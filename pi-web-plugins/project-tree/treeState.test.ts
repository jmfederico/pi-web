import { expect, it, vi } from "vitest";
import type { PluginCatalog, PluginSessionLifecycle, PluginSessionSnapshot } from "@jmfederico/pi-web/plugin-api";
import { ProjectTreeState, TreeList } from "./treeState.js";

const target = { projectId: "project", workspaceId: "workspace" };
const idle = { id: "idle", cwd: "/workspace", archived: false, pinned: false, runtime: "idle", created: null, modified: null, archivedAt: null } satisfies PluginSessionSnapshot;

function setup(get: PluginCatalog["sessions"]["get"], rows: readonly PluginSessionSnapshot[] = [idle]) {
  const unused = () => Promise.reject(new Error("Unexpected request"));
  const catalog: PluginCatalog = {
    version: 1, machineId: "machine",
    projects: { list: unused, get: unused },
    workspaces: { list: unused, get: unused },
    sessions: { list: () => Promise.resolve(rows), get },
  };
  const archive = vi.fn<PluginSessionLifecycle["archive"]>().mockResolvedValue(undefined);
  const service: PluginSessionLifecycle = {
    version: 1, machineId: "machine", archive,
    get: unused, pin: unused, unpin: unused, restore: unused, delete: unused,
  };
  const state = new ProjectTreeState(catalog, () => undefined);
  const workspace = state.workspace(target);
  state.startSelection(workspace);
  return { state, archive, service };
}

it("keeps existing rows and rereads when invalidated during an in-flight read", async () => {
  let resolve: ((rows: readonly PluginSessionSnapshot[]) => void) | undefined;
  const staleRead = new Promise<readonly PluginSessionSnapshot[]>((fulfill) => { resolve = fulfill; });
  const read = vi.fn<() => Promise<readonly PluginSessionSnapshot[]>>()
    .mockResolvedValueOnce([idle]).mockReturnValueOnce(staleRead).mockResolvedValueOnce([{ ...idle, name: "Renamed" }]);
  const list = new TreeList(read, new AbortController().signal, () => undefined);
  await list.load();
  const pending = list.load(true);
  list.invalidate();
  expect(list.load()).toBe(pending);
  expect(list.rows).toEqual([idle]);
  resolve?.([idle]);
  await pending;
  expect(list.rows).toEqual([{ ...idle, name: "Renamed" }]);
  expect(read).toHaveBeenCalledTimes(3);
});

it("rereads branches that were collapsed during a refresh when they reopen", async () => {
  const unused = () => Promise.reject(new Error("Unexpected request"));
  const workspaces = vi.fn(() => Promise.resolve([]));
  const sessions = vi.fn(() => Promise.resolve([idle]));
  const state = new ProjectTreeState({
    version: 1, machineId: "machine",
    projects: { list: () => Promise.resolve([{ id: target.projectId, name: "Project", path: "/project" }]), get: unused },
    workspaces: { list: workspaces, get: unused }, sessions: { list: sessions, get: unused },
  }, () => undefined);
  const project = state.project(target.projectId);
  const workspace = state.workspace(target);
  await project.workspaces.load();
  await workspace.sessions.load();
  await state.refresh();
  expect(workspaces).toHaveBeenCalledOnce();
  expect(sessions).toHaveBeenCalledOnce();
  await project.workspaces.load();
  await workspace.sessions.load();
  expect(workspaces).toHaveBeenCalledTimes(2);
  expect(sessions).toHaveBeenCalledTimes(2);
});

it("reports a partial batch and refuses to archive a checked session that became busy", async () => {
  const busy = { ...idle, id: "became-busy", runtime: "busy" } satisfies PluginSessionSnapshot;
  const get = vi.fn<PluginCatalog["sessions"]["get"]>().mockResolvedValueOnce(idle).mockResolvedValueOnce(busy);
  const { state, archive, service } = setup(get, [{ ...idle, archived: true }, busy]);
  state.selection?.checked.add(idle.id).add(busy.id);
  await state.updateChecked(service, "Session changed");
  expect(archive.mock.calls.map(([session]) => session)).toEqual([{ ...target, sessionId: idle.id }]);
  expect(state.result).toEqual({ archived: false, updated: 1, failed: 1, firstError: "Session changed" });
  expect(state.selection?.checked.size).toBe(0);
});

it("still accounts for a submitted session that a refresh prunes during the batch", async () => {
  const busy = { ...idle, id: "became-busy", runtime: "busy" } satisfies PluginSessionSnapshot;
  const get = vi.fn<PluginCatalog["sessions"]["get"]>().mockImplementation(({ sessionId }) => {
    // What a background refresh does once the row is no longer eligible.
    state.selection?.checked.delete(busy.id);
    return Promise.resolve(sessionId === busy.id ? busy : idle);
  });
  const { state, service } = setup(get);
  state.selection?.checked.add(idle.id).add(busy.id);
  await state.updateChecked(service, "Session changed");
  expect(state.result).toMatchObject({ updated: 1, failed: 1 });
});

it("does not start a mutation if the machine changes while the eligibility read is pending", async () => {
  let resolve: ((session: PluginSessionSnapshot) => void) | undefined;
  const pending = new Promise<PluginSessionSnapshot>((fulfill) => { resolve = fulfill; });
  const get = vi.fn<PluginCatalog["sessions"]["get"]>().mockReturnValue(pending);
  const { state, archive, service } = setup(get);
  state.selection?.checked.add(idle.id);
  const updating = state.updateChecked(service, "Session changed");
  state.dispose();
  expect(get.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  resolve?.(idle);
  await updating;
  expect(archive).not.toHaveBeenCalled();
});

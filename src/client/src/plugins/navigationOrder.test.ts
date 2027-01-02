import { expect, it, vi } from "vitest";
import type { PluginBrowserSessionList } from "../../../plugin-api";
import { NavigationOrderController, type NavigationOrderScope, type NavigationOrderSnapshot } from "../controllers/navigationOrderController";
import { createPluginCatalog } from "./catalog";
import { createPluginNavigationOrder } from "./navigationOrder";

function fixture(rows: unknown[], initialIds: string[], readBrowserSessions: () => PluginBrowserSessionList | undefined = () => undefined) {
  const lifetime = new AbortController();
  const list = vi.fn(() => Promise.resolve(rows));
  const save = vi.fn((_scope: NavigationOrderScope, ids: readonly string[], revision: number) => Promise.resolve({ ids: [...ids], revision: revision + 1 }));
  const onError = vi.fn();
  const controller = new NavigationOrderController({ load: () => Promise.resolve({ ids: initialIds, revision: 3 }), save }, { onError });
  const order = createPluginNavigationOrder("remote", lifetime.signal, createPluginCatalog("remote", lifetime.signal, list),
    () => controller, () => undefined, readBrowserSessions);
  return { order, controller, save, list, onError };
}

it("persists a scoped move without discarding hidden IDs and publishes the acknowledged order", async () => {
  const { order, save, list } = fixture(["a", "b", "c"].map((id) => ({ id, name: id, path: `/${id}` })), ["hidden", "b"]);
  const projects = { kind: "projects" } as const;
  await order.move(projects, { id: "c", neighborId: "b", placement: "before" });
  expect(list).toHaveBeenCalledWith("api/machines/remote/plugin-catalog/projects", expect.anything());
  expect(save).toHaveBeenCalledExactlyOnceWith({ kind: "projects", machineId: "remote" }, ["hidden", "c", "b", "a"], 3);
  expect(order.ids(projects)).toEqual(["hidden", "c", "b", "a"]);
  await expect(order.move(projects, { id: "a", neighborId: "hidden", placement: "before" })).rejects.toMatchObject({ code: "unavailable" });
  expect(save).toHaveBeenCalledOnce();
});

it("moves existing workspace pins without turning an unpinned session into a pin", async () => {
  const rows = ["a", "b", "c"].map((id) => ({ id, cwd: "/main", archived: false, pinned: true, runtime: "idle", created: null, modified: null, archivedAt: null }));
  const { order, save, onError, list } = fixture([...rows, { ...rows[0], id: "retained", hasParent: true }], ["a", "retained", "b"]);
  const pins = { kind: "session-pins", projectId: "p", workspaceId: "w" } as const;
  await expect(order.move(pins, { id: "c", neighborId: "a", placement: "before" })).rejects.toMatchObject({ code: "unavailable" });
  await expect(order.move(pins, { id: "retained", neighborId: "b", placement: "before" })).rejects.toMatchObject({ code: "unavailable" });
  expect(list).toHaveBeenCalledWith("api/machines/remote/plugin-catalog/projects/p/workspaces/w/sessions?archived=false", expect.anything());
  expect(save).not.toHaveBeenCalled();
  expect(onError).not.toHaveBeenCalled();
  await order.move(pins, { id: "b", neighborId: "a", placement: "before" });
  expect(save).toHaveBeenCalledExactlyOnceWith({ kind: "sessionPins", machineId: "remote", projectId: "p", workspaceId: "w" }, ["b", "a", "retained"], 3);
});

it("reorders a browser-only pin only in its selected workspace", async () => {
  const transient = { id: "creating:1", label: "New", persistence: "transient", messageCount: 0, archived: false, created: "now", modified: "now",
    hasParent: false, agentSubsession: false, busy: true, attention: { activity: "working", unread: false } } as const;
  const rows = [{ id: "a", cwd: "/main", archived: false, pinned: true, runtime: "idle", created: null, modified: null, archivedAt: null }];
  let workspaceId = "other";
  const { order, save } = fixture(rows, ["a", transient.id], () => ({
    workspace: { projectId: "p", workspaceId }, startingCount: 1, sessions: [transient],
  }));
  const pins = { kind: "session-pins", projectId: "p", workspaceId: "w" } as const;
  const move = { id: "a", neighborId: transient.id, placement: "after" } as const;
  await expect(order.move(pins, move)).rejects.toMatchObject({ code: "unavailable" });
  expect(save).not.toHaveBeenCalled();
  workspaceId = "w";
  await order.move(pins, move);
  expect(save).toHaveBeenCalledExactlyOnceWith({ kind: "sessionPins", machineId: "remote", projectId: "p", workspaceId: "w" }, [transient.id, "a"], 3);
});

it("does not write a move cancelled while waiting for an earlier navigation-order write", async () => {
  const { order, controller, save, onError } = fixture(["a", "b"].map((id) => ({ id, name: id, path: `/${id}` })), ["a"]);
  const projects = { kind: "projects" } as const;
  const scope = { ...projects, machineId: "remote" };
  let finishSave!: (snapshot: NavigationOrderSnapshot) => void;
  save.mockReturnValueOnce(new Promise((resolve) => { finishSave = resolve; }));
  const prior = controller.mutate(scope, () => ["a", "b"]);
  const originalMutate = controller.mutate.bind(controller);
  const queued = new Promise<void>((resolve) => {
    vi.spyOn(controller, "mutate").mockImplementationOnce((scope, mutation) => {
      const result = originalMutate(scope, mutation);
      resolve();
      return result;
    });
  });
  const abort = new AbortController();
  const move = order.move(projects, { id: "b", neighborId: "a", placement: "before" }, { signal: abort.signal });
  const rejected = expect(move).rejects.toMatchObject({ name: "AbortError" });
  await queued;
  abort.abort();
  finishSave({ ids: ["a", "b"], revision: 4 });
  await prior;
  await rejected;
  expect(save).toHaveBeenCalledOnce();
  expect(onError).not.toHaveBeenCalled();
});

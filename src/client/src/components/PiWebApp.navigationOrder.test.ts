// @vitest-environment happy-dom

import { LitElement } from "lit";
import { afterEach, expect, it, vi } from "vitest";
import { initialAppState, type AppState } from "../appState";
import type { Project, SessionInfo, Workspace } from "../api";
import { NavigationOrderController, type NavigationOrderPort, type NavigationOrderScope } from "../controllers/navigationOrderController";
import { PluginRegistry } from "../plugins/registry";
import { PiWebApp } from "./PiWebApp";
import { RealtimeSocket } from "../sessionSocket";
import { ProjectList } from "./ProjectList";
import { WorkspaceList } from "./WorkspaceList";
import { SessionList, sessionNavigationMessages } from "./SessionList";
import type { AppAction } from "../actions";

class NavigationOrderApp extends PiWebApp {
  override connectedCallback(): void { LitElement.prototype.connectedCallback.call(this); }
}
customElements.define("navigation-order-test-app", NavigationOrderApp);

afterEach(() => {
  document.body.replaceChildren();
  localStorage.clear();
  sessionStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("renders saved scoped orders and saves menu moves and root pins without ordering other sessions", async () => {
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("cancelAnimationFrame", () => undefined);
  const app = new NavigationOrderApp();
  const secondProject = project("b");
  const projects = [project("a"), secondProject];
  const workspace: Workspace = { id: "ws", projectId: "a", label: "main", path: "/repo", isMain: true, effectiveConfig: {} };
  const root = session("root");
  const sessions = [root, session("other")];
  Reflect.set(app, "state", { ...initialAppState(), projects, selectedProject: projects[0], workspaces: [workspace], selectedWorkspace: workspace, sessions, mainView: "navigation" });
  const save = vi.fn<NavigationOrderPort["save"]>((_scope, ids, revision) => Promise.resolve({ ids: [...ids], revision: revision + 1 }));
  const load = vi.fn<NavigationOrderPort["load"]>((scope) => Promise.resolve({ ids: scope.kind === "projects" ? ["b", "a"] : [], revision: 0 }));
  const controller = new NavigationOrderController({ load, save }, { onChange: () => { Reflect.set(app, "navigationOrderVersion", Number(Reflect.get(app, "navigationOrderVersion")) + 1); } });
  Reflect.set(app, "navigationOrder", controller);
  const projectScope: NavigationOrderScope = { kind: "projects", machineId: "local" };
  await controller.ensure(projectScope);
  document.body.append(app);
  const panel = await mountedNavigationPanel(app);
  const projectList = panel.shadowRoot?.querySelector("project-list");
  const sessionList = panel.shadowRoot?.querySelector("session-list");
  if (!(projectList instanceof ProjectList) || !(sessionList instanceof SessionList)) throw new Error("Missing navigation widgets");
  expect(projectList.projects.map((item) => item.id)).toEqual(["b", "a"]);
  Reflect.set(app, "navigationOrderConnected", true);
  const setState: unknown = Reflect.get(app, "setState");
  if (typeof setState !== "function") throw new Error("Missing state setter");
  const patch: Partial<AppState> = { error: "Unrelated state update" };
  Reflect.apply(setState, app, [patch]);
  expect(load).toHaveBeenCalledOnce();
  projectList.onMove?.(secondProject, 1);
  // Explicit scope load joins the controller's serialized mutation queue.
  await controller.mutate(projectScope, (ids) => ids);
  await app.updateComplete;
  await panel.updateComplete;
  expect(projectList.projects.map((item) => item.id)).toEqual(["a", "b"]);
  expect(save).toHaveBeenCalledWith(projectScope, ["a", "b"], 0);

  sessionList.onPin?.(root);
  const pinScope: NavigationOrderScope = { kind: "sessionPins", machineId: "local", projectId: "a", workspaceId: "ws" };
  await controller.mutate(pinScope, (ids) => ids);
  await app.updateComplete;
  await panel.updateComplete;
  expect(sessionList.pinnedRootIds).toEqual(["root"]);
  expect(sessionList.sessions).toBe(sessions);
  expect(save).toHaveBeenLastCalledWith(pinScope, ["root"], 0);

  sessionList.onPin?.({ ...session("child"), parentSessionPath: root.path });
  await controller.mutate(pinScope, (ids) => ids);
  expect(save).toHaveBeenCalledTimes(2);
});

it("uses one shortcut to pin and unpin the selected root without changing other pins", async () => {
  const app = new NavigationOrderApp();
  const workspace: Workspace = { id: "ws", projectId: "a", label: "main", path: "/repo", isMain: true, effectiveConfig: {} };
  const root = session("root");
  const child = { ...session("child"), parentSessionPath: root.path };
  const archived = { ...session("archived"), archived: true };
  const state = { ...initialAppState(), selectedWorkspace: workspace, sessions: [root, child, archived] };
  Reflect.set(app, "state", { ...state, selectedSession: root });
  const actionId = "app.session.toggle-pin";
  Reflect.set(app, "shortcutConfig", { [actionId]: "mod+shift+p" });
  const scope: NavigationOrderScope = { kind: "sessionPins", machineId: "local", projectId: "a", workspaceId: "ws" };
  const save = vi.fn<NavigationOrderPort["save"]>((_scope, ids, revision) => Promise.resolve({ ids: [...ids], revision: revision + 1 }));
  const controller = new NavigationOrderController({ load: () => Promise.resolve({ ids: ["other-pin", "root"], revision: 1 }), save });
  Reflect.set(app, "navigationOrder", controller);
  const getActions: unknown = Reflect.get(app, "getActions");
  if (!isActionProvider(getActions)) throw new Error("Missing action provider");
  const pinAction = () => getActions.call(app).find(({ id }) => id === actionId);
  // The render-only fixture does not connect the app's window listener.
  const dispatch: unknown = Reflect.get(app, "onKeyDown");
  if (typeof dispatch !== "function") throw new Error("Missing keyboard dispatcher");
  const pressShortcut = () => {
    const event = new KeyboardEvent("keydown", { key: "P", ctrlKey: true, shiftKey: true, cancelable: true });
    Reflect.apply(dispatch, app, [event]);
    return event.defaultPrevented;
  };

  // Before the saved pins load, the action must not claim it will add a pin.
  expect(pinAction()?.title).toBe(sessionNavigationMessages.t("togglePin"));
  expect(pressShortcut()).toBe(true);
  await controller.mutate(scope, (ids) => ids);
  expect(save).toHaveBeenLastCalledWith(scope, ["other-pin"], 1);

  expect(pinAction()?.title).toBe(sessionNavigationMessages.t("pin"));
  expect(pressShortcut()).toBe(true);
  await controller.mutate(scope, (ids) => ids);
  expect(save).toHaveBeenLastCalledWith(scope, ["other-pin", "root"], 2);
  expect(pinAction()?.title).toBe(sessionNavigationMessages.t("unpin"));
  expect(pressShortcut()).toBe(true);
  await controller.mutate(scope, (ids) => ids);
  expect(save).toHaveBeenLastCalledWith(scope, ["other-pin"], 3);

  for (const selectedSession of [child, archived, undefined]) {
    Reflect.set(app, "state", { ...state, selectedSession });
    expect(pressShortcut()).toBe(false);
  }
  await controller.mutate(scope, (ids) => ids);
  expect(save).toHaveBeenCalledTimes(3);
});

it("wires workspace and pinned-root drops to their durable scopes without pruning hidden entries", async () => {
  const app = new NavigationOrderApp();
  const firstWorkspace: Workspace = { id: "ws-a", projectId: "a", label: "main", path: "/repo", isMain: true, effectiveConfig: {} };
  const secondWorkspace: Workspace = { ...firstWorkspace, id: "ws-b", label: "branch", isMain: false };
  const first = session("first");
  const second = session("second");
  const recent = session("recent");
  const child = { ...session("child"), parentSessionPath: first.path };
  Reflect.set(app, "state", {
    ...initialAppState(), projects: [project("a")], selectedProject: project("a"),
    workspaces: [firstWorkspace, secondWorkspace], selectedWorkspace: firstWorkspace,
    sessions: [first, child, second, recent], mainView: "navigation",
  });
  const save = vi.fn<NavigationOrderPort["save"]>((_scope, ids, revision) => Promise.resolve({ ids: [...ids], revision: revision + 1 }));
  const controller = new NavigationOrderController({
    load: (scope) => Promise.resolve({ ids: scope.kind === "workspaces" ? ["hidden-workspace", "ws-a", "ws-b"] : ["hidden-pin", "first", "second"], revision: 4 }),
    save,
  }, { onChange: () => { Reflect.set(app, "navigationOrderVersion", Number(Reflect.get(app, "navigationOrderVersion")) + 1); } });
  Reflect.set(app, "navigationOrder", controller);
  const workspaceScope: NavigationOrderScope = { kind: "workspaces", machineId: "local", projectId: "a" };
  const pinScope: NavigationOrderScope = { kind: "sessionPins", machineId: "local", projectId: "a", workspaceId: "ws-a" };
  await Promise.all([controller.ensure(workspaceScope), controller.ensure(pinScope)]);
  document.body.append(app);
  const panel = await mountedNavigationPanel(app);
  const workspaces = panel.shadowRoot?.querySelector("workspace-list");
  const sessions = panel.shadowRoot?.querySelector("session-list");
  if (!(workspaces instanceof WorkspaceList) || !(sessions instanceof SessionList)) throw new Error("Missing navigation lists");
  await Promise.all([workspaces.updateComplete, sessions.updateComplete]);
  expect(workspaces.projectId).toBe("a");
  expect([sessions.machineId, sessions.projectId, sessions.workspaceId]).toEqual(["local", "a", "ws-a"]);
  workspaces.onReorder?.(secondWorkspace, firstWorkspace, "before");
  sessions.onReorderPin?.(second, first, "before");
  await Promise.all([controller.mutate(workspaceScope, (ids) => ids), controller.mutate(pinScope, (ids) => ids)]);
  expect(save).toHaveBeenCalledWith(workspaceScope, ["hidden-workspace", "ws-b", "ws-a"], 4);
  expect(save).toHaveBeenCalledWith(pinScope, ["hidden-pin", "second", "first"], 4);
  // Neither a recent root nor a child becomes a pin through the reorder boundary.
  sessions.onReorderPin?.(recent, first, "before");
  sessions.onReorderPin?.(child, first, "before");
  await controller.mutate(pinScope, (ids) => ids);
  expect(save).toHaveBeenCalledTimes(2);

});

it.each(["handleRealtimeEvent", "handleMachineActivityEvent"])("refreshes explicitly scoped pins through %s without using selected workspace", async (handler) => {
  const app = new NavigationOrderApp();
  const load = vi.fn<NavigationOrderPort["load"]>().mockResolvedValue({ ids: [], revision: 0 });
  const controller = new NavigationOrderController({ load, save: vi.fn() });
  Reflect.set(app, "navigationOrder", controller);
  const scope: NavigationOrderScope = { kind: "sessionPins", machineId: "remote", projectId: "background-project", workspaceId: "background-workspace" };
  await controller.ensure(scope);
  load.mockClear().mockResolvedValue({ ids: ["external-pin"], revision: 2 });
  const handle: unknown = Reflect.get(app, handler);
  if (typeof handle !== "function") throw new Error("Missing event handler");
  Reflect.apply(handle, app, ["remote", { type: "session-pins.changed", projectId: scope.projectId, workspaceId: scope.workspaceId, revision: 2 }]);
  // Join the same serialized queue to observe the event-triggered refresh.
  await controller.mutate(scope, (ids) => ids);
  expect(load).toHaveBeenCalledExactlyOnceWith(scope);
  expect(controller.ids(scope)).toEqual(["external-pin"]);
  expect(controller.ids({ ...scope, machineId: "local" })).toEqual([]);
});

it("reloads cached pins for the captured machine on socket opens without following selection", () => {
  const app = new NavigationOrderApp();
  const controller = new NavigationOrderController({ load: vi.fn(), save: vi.fn() });
  Reflect.set(app, "navigationOrder", controller);
  const refreshPins = vi.spyOn(controller, "refreshSessionPins").mockResolvedValue(undefined);
  for (const name of ["sessions", "workspaces", "sessionUnread", "serverNotices"]) {
    const target: unknown = Reflect.get(app, name);
    if (typeof target !== "object" || target === null) throw new Error("Missing controller");
    for (const method of ["refreshCurrentWorkspaceSessions", "refreshSelectedProjectTopology", "refresh"]) {
      if (Reflect.has(target, method)) Reflect.set(target, method, vi.fn().mockResolvedValue(undefined));
    }
  }
  const connect = vi.spyOn(RealtimeSocket.prototype, "connect").mockImplementation(() => undefined);
  const connectRealtime: unknown = Reflect.get(app, "connectRealtime");
  if (typeof connectRealtime !== "function") throw new Error("Missing realtime connection");
  Reflect.apply(connectRealtime, app, []);
  const onOpen = connect.mock.calls[0]?.[1];
  if (onOpen === undefined) throw new Error("Missing socket open handler");
  const plugins: unknown = Reflect.get(app, "plugins");
  const options: unknown = plugins instanceof PluginRegistry ? Reflect.get(plugins, "options") : undefined;
  const host: unknown = typeof options === "object" && options !== null ? Reflect.get(options, "callbackHost") : undefined;
  const subscribe: unknown = typeof host === "object" && host !== null ? Reflect.get(host, "onCatalogChange") : undefined;
  if (typeof subscribe !== "function") throw new Error("Missing catalog change host");
  const changed = vi.fn();
  Reflect.apply(subscribe, host, ["local", changed]);
  onOpen();
  // Changes during the gap were never broadcast, so both kinds of read are suspect.
  expect(changed.mock.calls).toEqual([[{ kind: "projects" }], [{ kind: "sessions" }]]);
  const handle: unknown = Reflect.get(app, "handleRealtimeEvent");
  if (typeof handle !== "function") throw new Error("Missing event handler");
  Reflect.apply(handle, app, ["local", { type: "session.metadata", sessionId: "background", metadata: {} }]);
  expect(changed).toHaveBeenLastCalledWith({ kind: "sessions", sessionId: "background" });
  changed.mockClear();
  Reflect.set(app, "state", { ...initialAppState(), selectedMachine: { id: "remote", name: "Remote", kind: "remote", createdAt: "now", updatedAt: "now" } });
  onOpen();
  expect(changed).not.toHaveBeenCalled();
  expect(refreshPins.mock.calls).toEqual([["local"], ["local"]]);
});

async function mountedNavigationPanel(app: PiWebApp): Promise<LitElement> {
  const ready: unknown = Reflect.get(app, "builtInPluginsReady");
  if (!(ready instanceof Promise)) throw new Error("Missing built-in plugin startup");
  await ready;
  await app.updateComplete;
  const panel = app.shadowRoot?.querySelector("pi-web-standard-sidebar");
  if (!(panel instanceof LitElement)) throw new Error("Missing navigation panel");
  await panel.updateComplete;
  return panel;
}

function isActionProvider(value: unknown): value is (this: PiWebApp) => AppAction[] {
  return typeof value === "function";
}

function project(id: string): Project {
  return { id, name: id, path: `/repo/${id}`, createdAt: "2026-10-01T00:00:00Z" };
}
function session(id: string): SessionInfo {
  return { id, name: id, path: `/sessions/${id}.jsonl`, cwd: "/repo", created: "2026-10-01T00:00:00Z", modified: "2026-10-01T00:00:00Z", messageCount: 1, firstMessage: id };
}

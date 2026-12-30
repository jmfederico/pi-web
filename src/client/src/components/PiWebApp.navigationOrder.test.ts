// @vitest-environment happy-dom

import { LitElement } from "lit";
import { afterEach, expect, it, vi } from "vitest";
import { initialAppState, type AppState } from "../appState";
import { workspacesApi, type Project, type SessionInfo, type Workspace } from "../api";
import { navigationOrderPort } from "../api/navigationOrder";
import { NavigationOrderController, type NavigationOrderPort, type NavigationOrderScope } from "../controllers/navigationOrderController";
import { PluginRegistry } from "../plugins/registry";
import { PiWebApp } from "./PiWebApp";
import { RealtimeSocket } from "../sessionSocket";
import { installPopoverFake } from "./anchoredPopup.testSupport";
import { sessionNavigationMessages } from "./sessionNavigationText";
import { registerStandardSidebar } from "./standardSidebar.testSupport";
import { themeStylesheetFetch } from "./themeStylesheetFetch.testSupport";
import type { AppAction } from "../actions";

installPopoverFake();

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
  // Happy-dom cannot track the return focus across the menu and row's sibling shadow roots.
  vi.spyOn(HTMLElement.prototype, "focus").mockImplementation(() => undefined);
  const app = new NavigationOrderApp();
  const secondProject = project("b");
  const projects = [project("a"), secondProject];
  const workspace: Workspace = { id: "ws", projectId: "a", label: "main", path: "/repo", isMain: true, effectiveConfig: {} };
  const root = session("root");
  const sessions = [root, { ...session("child"), parentSessionPath: root.path }, session("other")];
  Reflect.set(app, "state", { ...initialAppState(), projects, selectedProject: projects[0], workspaces: [workspace], selectedWorkspace: workspace, sessions, mainView: "navigation" });
  const save = recordOrderWrites();
  const load = vi.spyOn(navigationOrderPort, "load").mockImplementation((scope) => Promise.resolve({ ids: scope.kind === "projects" ? ["b", "a"] : [], revision: 0 }));
  const projectScope: NavigationOrderScope = { kind: "projects", machineId: "local" };
  const pinScope: NavigationOrderScope = { kind: "sessionPins", machineId: "local", projectId: "a", workspaceId: "ws" };
  const workspaceScope: NavigationOrderScope = { kind: "workspaces", machineId: "local", projectId: "a" };
  vi.spyOn(workspacesApi, "workspaces").mockResolvedValue([]);
  const panel = await mountedNavigationPanel(app);
  await vi.waitFor(() => {
    expect(reorderIds(panel, "projects")).toEqual(["b", "a"]);
    expect(load).toHaveBeenCalledWith(workspaceScope);
    expect(load).toHaveBeenCalledWith(pinScope);
  });
  load.mockClear();
  Reflect.set(app, "navigationOrderConnected", true);
  const setState: unknown = Reflect.get(app, "setState");
  if (typeof setState !== "function") throw new Error("Missing state setter");
  const patch: Partial<AppState> = { error: "Unrelated state update" };
  Reflect.apply(setState, app, [patch]);
  await app.updateComplete;
  await panel.updateComplete;
  expect(load).not.toHaveBeenCalled();
  const projectMenu = await openRowMenu(app, panel, "projects", "b");
  menuButton(projectMenu, "Move down").click();
  await vi.waitFor(() => { expect(reorderIds(panel, "projects")).toEqual(["a", "b"]); });
  expect(save).toHaveBeenCalledWith(projectScope, ["a", "b"], 0);

  const rootMenu = await openRowMenu(app, panel, "sessions", "root");
  menuButton(rootMenu, "Pin session").click();
  await vi.waitFor(() => { expect(reorderIds(panel, "sessions")).toEqual(["root"]); });
  expect(save).toHaveBeenLastCalledWith(pinScope, ["root"], 0);

  const childMenu = await openRowMenu(app, panel, "sessions", "child");
  expect([...childMenu.querySelectorAll("button")].map((button) => button.textContent.trim())).not.toContain("Pin session");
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
  const save = recordOrderWrites();
  vi.spyOn(navigationOrderPort, "load").mockImplementation((scope) => Promise.resolve({
    ids: scope.kind === "workspaces" ? ["hidden-workspace", "ws-a", "ws-b"] : scope.kind === "sessionPins" ? ["hidden-pin", "first", "second"] : [],
    revision: 4,
  }));
  const workspaceScope: NavigationOrderScope = { kind: "workspaces", machineId: "local", projectId: "a" };
  const pinScope: NavigationOrderScope = { kind: "sessionPins", machineId: "local", projectId: "a", workspaceId: "ws-a" };
  const panel = await mountedNavigationPanel(app, new Map<string, unknown>([
    ["/api/machines/local/plugin-catalog/projects/a/workspaces", [firstWorkspace, secondWorkspace]],
    ["/api/machines/local/plugin-catalog/projects/a/workspaces/ws-a/sessions", [first, child, second, recent].map((row) => ({
      ...row, archived: false, archivedAt: null, pinned: row === first || row === second, runtime: "not-hosted",
    }))],
  ]));
  await vi.waitFor(() => {
    expect(reorderIds(panel, "workspaces")).toEqual(["ws-a", "ws-b"]);
    expect(reorderIds(panel, "sessions")).toEqual(["first", "second"]);
  });
  dragBeforeFirstRow(panel, "workspaces", "branch");
  dragBeforeFirstRow(panel, "sessions", "second");
  await vi.waitFor(() => {
    expect(reorderIds(panel, "workspaces")).toEqual(["ws-b", "ws-a"]);
    expect(reorderIds(panel, "sessions")).toEqual(["second", "first"]);
  });
  expect(save).toHaveBeenCalledWith(workspaceScope, ["hidden-workspace", "ws-b", "ws-a"], 4);
  expect(save).toHaveBeenCalledWith(pinScope, ["hidden-pin", "second", "first"], 4);
  // Recent roots and children are visible but are not part of the pinned reorder group.
  for (const label of ["recent", "child"]) expect(sidebarRow(panel, "sessions", label).hasAttribute("data-reorder-id")).toBe(false);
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

type Section = "projects" | "workspaces" | "sessions";

function recordOrderWrites() {
  return vi.spyOn(navigationOrderPort, "save").mockImplementation((_scope, ids, revision) => Promise.resolve({ ids: [...ids], revision: revision + 1 }));
}

async function mountedNavigationPanel(app: PiWebApp, catalogReads: ReadonlyMap<string, unknown> = new Map()): Promise<LitElement> {
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("cancelAnimationFrame", () => undefined);
  vi.stubGlobal("fetch", themeStylesheetFetch((input) => {
    const path = new URL(input instanceof Request ? input.url : input, location.href).pathname;
    if (!catalogReads.has(path)) return Promise.reject(new Error(`Unexpected request: ${path}`));
    return Promise.resolve(Response.json(catalogReads.get(path)));
  }));
  await registerStandardSidebar(app);
  document.body.append(app);
  await app.updateComplete;
  const panel = app.shadowRoot?.querySelector("pi-web-bundled-standard-sidebar");
  if (!(panel instanceof LitElement)) throw new Error("Missing bundled navigation panel");
  await panel.updateComplete;
  return panel;
}

function sidebarRow(panel: LitElement, section: Section, label: string): HTMLElement {
  const trigger = [...panel.renderRoot.querySelectorAll<HTMLButtonElement>(`#rows-${section} .ui-nav-row-action`)]
    .find((button) => button.getAttribute("aria-label") === `Actions for ${label}`);
  const row = trigger?.closest<HTMLElement>(".ui-nav-row");
  if (row === undefined || row === null) throw new Error(`Missing ${section} row for ${label}`);
  return row;
}

function reorderIds(panel: LitElement, section: Section): string[] {
  return [...panel.renderRoot.querySelectorAll<HTMLElement>(`#rows-${section} [data-reorder-id]`)].map((row) => row.dataset["reorderId"] ?? "");
}

async function openRowMenu(app: PiWebApp, panel: LitElement, section: Section, label: string): Promise<ShadowRoot> {
  const trigger = sidebarRow(panel, section, label).querySelector<HTMLButtonElement>(".ui-nav-row-action");
  if (trigger === null) throw new Error(`Missing actions for ${label}`);
  trigger.click();
  return vi.waitFor(async () => {
    const menu = app.shadowRoot?.querySelector(`[popover][aria-label="Actions for ${label}"] navigation-row-menu`);
    if (!(menu instanceof LitElement)) throw new Error(`Missing menu for ${label}`);
    await menu.updateComplete;
    if (menu.shadowRoot === null) throw new Error(`Missing menu surface for ${label}`);
    return menu.shadowRoot;
  });
}

function menuButton(menu: ShadowRoot, label: string): HTMLButtonElement {
  const button = [...menu.querySelectorAll("button")].find((candidate) => candidate.textContent.trim() === label);
  if (button === undefined) throw new Error(`Missing action: ${label}`);
  return button;
}

// Provide fixed hit positions in happy-dom; the assertion is the package's durable order command, not drag geometry.
function dragBeforeFirstRow(panel: LitElement, section: Section, label: string): void {
  const body = panel.renderRoot.querySelector(`#rows-${section}`);
  if (body === null) throw new Error(`Missing ${section} rows`);
  vi.spyOn(body, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 100, 120));
  const rows = [...body.querySelectorAll("[data-reorder-id]")];
  rows.forEach((row, index) => {
    vi.spyOn(row, "getBoundingClientRect").mockReturnValue(new DOMRect(0, index * 30, 100, 30));
  });
  const pointer = (type: string, clientY: number) => new PointerEvent(type, {
    bubbles: true, cancelable: true, isPrimary: true, pointerId: 1, pointerType: "mouse", clientX: 30, clientY,
  });
  sidebarRow(panel, section, label).dispatchEvent(pointer("pointerdown", 45));
  document.dispatchEvent(pointer("pointermove", 5));
  document.dispatchEvent(pointer("pointerup", 5));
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

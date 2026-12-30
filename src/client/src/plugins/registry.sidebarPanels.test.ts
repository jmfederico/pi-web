import { html } from "lit";
import { expect, it, vi } from "vitest";
import type { PluginCatalogChange, PluginHelpersFor, PluginSessionSnapshot, SidebarPanelContextV6, SidebarPanelContributionV6 } from "../../../plugin-api";
import { testCallbackHost } from "./callbackHost.testSupport";
import { PluginRegistry } from "./registry";
import type { PiWebPlugin } from "./types";

const context = {
  machine: { id: "remote", name: "Remote", kind: "remote" } as const,
  state: { selectedProject: { id: "demo", name: "Demo", path: "/demo" } },
};

it("exposes active sidebar panels with machine-bound helpers, but never as route tools", async () => {
  let enabled = true;
  const registry = new PluginRegistry({ isContributionEnabled: () => enabled });
  const template = html`Alternate sidebar`;
  const render = vi.fn<(context: SidebarPanelContextV6) => typeof template>(() => template);
  await registry.register({ id: "alternate", plugin: sidebarPlugin({ id: "browse", title: "Browse", render }) });

  const [panel] = registry.getSidebarPanels("remote");
  const mount = new AbortController();
  expect(panel?.id).toBe("alternate:browse");
  expect(registry.resolveWorkspacePanelRouteId("alternate:browse", "remote")).toBeUndefined();
  expect(panel?.render(context, mount.signal)).toBe(template);
  const invocation = render.mock.calls[0]?.[0];
  expect(invocation).toMatchObject(context);
  expect(invocation?.helpers.target).toEqual({ machineId: "remote" });
  expect(invocation?.helpers.machine.catalog.machineId).toBe("remote");

  enabled = false;
  expect(registry.getSidebarPanels("remote")).toEqual([]);
  expect(panel?.render(context, mount.signal)).toBeUndefined();
  enabled = true;
  await registry.dispose();
  expect(registry.getSidebarPanels("remote")).toEqual([]);
  expect(panel?.render(context, mount.signal)).toBeUndefined();
  expect(render).toHaveBeenCalledOnce();
});

it("uses the shared machine helpers and lets a sidebar opt into mount-bound cleanup", async () => {
  const session: PluginSessionSnapshot = {
    id: "session", cwd: "/demo", archived: false, archivedAt: null, pinned: false, runtime: "idle", created: null, modified: null,
  };
  const listeners = new Set<(change: PluginCatalogChange) => void>();
  const load = vi.fn(() => Promise.resolve());
  const loadedIds = vi.fn(() => ["session"]);
  const sessionAttention = vi.fn(() => ({ unread: true, activity: "working" as const }));
  const registry = new PluginRegistry({ callbackHost: {
    ...testCallbackHost(), sessionAttention, navigationOrder: { ...testCallbackHost().navigationOrder, load, loadedIds },
    onCatalogChange: (machineId, listener) => {
      expect(machineId).toBe("remote");
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  } });
  const render = vi.fn<SidebarPanelContributionV6["render"]>(() => html``);
  await registry.register({ id: "alternate", plugin: sidebarPlugin({ id: "browse", title: "Browse", render }) });
  const mount = new AbortController();
  registry.getSidebarPanels("remote")[0]?.render(context, mount.signal);
  const helpers = render.mock.calls[0]?.[0].helpers;
  if (helpers === undefined) throw new Error("Expected sidebar helpers");
  const { machine, mountSignal } = helpers;
  if (mountSignal === undefined) throw new Error("Expected a panel mount signal");
  expect(mountSignal.aborted).toBe(false);
  registry.getSidebarPanels("remote")[0]?.render(context, mount.signal);
  expect(render.mock.calls[1]?.[0].helpers.mountSignal).toBe(mountSignal);

  expect(machine.sessions.attention(session)).toEqual({ unread: true, activity: "working" });
  expect(sessionAttention).toHaveBeenCalledExactlyOnceWith("remote", session);
  const pins = { kind: "session-pins", projectId: "demo", workspaceId: "main" } as const;
  await machine.order.load(pins);
  expect(load).toHaveBeenCalledExactlyOnceWith({ kind: "sessionPins", machineId: "remote", projectId: "demo", workspaceId: "main" });
  expect(machine.order.ids({ kind: "projects" })).toEqual(["session"]);
  expect(loadedIds).toHaveBeenCalledExactlyOnceWith({ kind: "projects", machineId: "remote" });
  await expect(machine.order.load({ ...pins, workspaceId: "" })).rejects.toBeInstanceOf(TypeError);
  let finish: (() => void) | undefined;
  load.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
  const interrupted = machine.order.load(pins);

  const kept = vi.fn();
  machine.onCatalogChange(vi.fn())();
  machine.onCatalogChange(kept, { signal: mountSignal });
  expect(listeners.size).toBe(1);
  for (const listener of listeners) listener({ kind: "sessions", sessionId: session.id });
  expect(kept).toHaveBeenCalledExactlyOnceWith({ kind: "sessions", sessionId: session.id });

  mount.abort();
  expect(mountSignal.aborted).toBe(true);
  expect(listeners.size).toBe(0);
  expect(helpers.signal.aborted).toBe(false);
  expect(machine.sessions.attention(session).unread).toBe(true);
  await registry.dispose();
  expect(() => machine.sessions.attention(session)).toThrow(expect.objectContaining({ name: "AbortError" }));
  await expect(machine.order.load(pins)).rejects.toMatchObject({ name: "AbortError" });
  finish?.();
  await expect(interrupted).rejects.toMatchObject({ name: "AbortError" });
});

it("exposes navigation operations from activation without a sidebar contribution", async () => {
  const target = { machineId: "remote", projectId: "demo", workspaceId: "main" };
  const startSession = vi.fn(() => Promise.resolve());
  const openProject = vi.fn();
  const openWorkspace = vi.fn();
  const runBrowserSessionCommand = vi.fn();
  const labels = { workspace: () => [], session: () => [] };
  const resolveLabels = vi.fn(() => Promise.resolve(labels));
  const snapshot = { projects: [], loadingProjects: true };
  const getSnapshot = vi.fn(() => snapshot);
  const currentLabels = vi.fn(() => []);
  let selected = "remote";
  let workspaceId = "main";
  const host = testCallbackHost();
  const registry = new PluginRegistry({ callbackHost: {
    ...host, currentTarget: () => ({ machineId: selected, projectId: target.projectId, workspaceId }),
    runBrowserSessionCommand,
    navigationRows: { ...host.navigationRows, getSnapshot, currentLabels, openProject, openWorkspace, startSession, resolveLabels },
  } });
  let lookup: (() => ReturnType<PluginHelpersFor>) | undefined;
  await registry.register({ id: "background", plugin: {
    apiVersion: 6, name: "Background", activate: ({ helpersFor }) => {
      if (helpersFor === undefined) throw new Error("Expected v6 activation helpers");
      lookup = () => helpersFor({ machineId: target.machineId });
      return { contributions: {} };
    },
  } });
  const helpers = await lookup?.();
  if (helpers?.machine === undefined) throw new Error("Expected machine helpers");
  const { navigationRows, sessions } = helpers.machine;
  expect(helpers.mountSignal).toBeUndefined();
  expect(navigationRows.getSnapshot()).toBe(snapshot);
  const loadedRow = { kind: "workspace", projectId: target.projectId, workspaceId: target.workspaceId } as const;
  expect(navigationRows.currentLabels(loadedRow)).toEqual([]);
  expect(currentLabels).toHaveBeenCalledExactlyOnceWith(loadedRow);
  await navigationRows.startSession(target);
  expect(startSession).toHaveBeenCalledExactlyOnceWith(target, helpers.signal);
  await expect(navigationRows.resolveLabels(target)).resolves.toBe(labels);
  expect(resolveLabels).toHaveBeenCalledExactlyOnceWith(target, helpers.signal);
  await navigationRows.open({ kind: "project", projectId: target.projectId });
  expect(openProject).toHaveBeenCalledExactlyOnceWith(target.projectId);
  await navigationRows.open({ kind: "workspace", ...target });
  expect(openWorkspace).toHaveBeenCalledExactlyOnceWith(target);
  const discard = { kind: "discard", sessionId: "draft" } as const;
  await sessions.browser.run(target, discard);
  expect(runBrowserSessionCommand).toHaveBeenCalledExactlyOnceWith(discard);
  workspaceId = "other";
  await expect(sessions.browser.run(target, discard)).rejects.toMatchObject({ code: "not-selected" });
  expect(runBrowserSessionCommand).toHaveBeenCalledOnce();

  const operation = new AbortController();
  operation.abort();
  await expect(navigationRows.startSession(target, { signal: operation.signal })).rejects.toMatchObject({ name: "AbortError" });
  selected = "local";
  expect(() => navigationRows.getSnapshot()).toThrow(expect.objectContaining({ code: "not-selected" }));
  expect(() => navigationRows.currentLabels(loadedRow)).toThrow(expect.objectContaining({ code: "not-selected" }));
  await expect(navigationRows.resolveLabels(target)).rejects.toMatchObject({ code: "not-selected" });
  await registry.dispose();
});

it("uses normal precedence for portable and machine-specific sidebar panels", async () => {
  const registry = new PluginRegistry();
  const plugin = sidebarPlugin({ id: "browse", title: "Browse", render: () => html`` });
  await registry.register({ id: "alternate", plugin });
  await registry.register({ id: "remote-alternate", sourcePluginId: "alternate", machineId: "remote", machineSpecific: true, plugin });

  expect(registry.getSidebarPanels("local").map(({ id }) => id)).toEqual(["alternate:browse"]);
  expect(registry.getSidebarPanels("remote").map(({ id }) => id)).toEqual(["remote-alternate:browse"]);
  expect(registry.getSidebarPanels("other").map(({ id }) => id)).toEqual(["alternate:browse"]);
  await registry.dispose();
});

it.each([
  { apiVersion: 4, title: "Browse", message: "Sidebar panel contributions require browser API v6" },
  { apiVersion: 5, title: "Browse", message: "Sidebar panel contributions require browser API v6" },
  { apiVersion: 6, title: " ", message: "Sidebar panels in alternate need an ID, a non-empty title, and a render callback" },
] as const)("does not publish an invalid sidebar contribution (v$apiVersion: $message)", async ({ apiVersion, title, message }) => {
  const registry = new PluginRegistry();
  const plugin = sidebarPlugin({ id: "browse", title: "Browse", render: () => html`` }, { id: "invalid", title, render: () => html`` });
  await expect(registry.register({ id: "alternate", plugin: { ...plugin, apiVersion } })).rejects.toMatchObject({ phase: "validate", message });
  expect(registry.getSidebarPanels("local")).toEqual([]);
  expect(registry.hasPlugin("alternate")).toBe(false);
  await registry.dispose();
});

function sidebarPlugin(...sidebarPanels: SidebarPanelContributionV6[]): PiWebPlugin {
  return { apiVersion: 6, name: "Alternate", activate: () => ({ contributions: { sidebarPanels } }) };
}

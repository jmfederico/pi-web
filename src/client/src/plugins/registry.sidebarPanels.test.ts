import { html } from "lit";
import { expect, it, vi } from "vitest";
import type { PluginCatalogChange, PluginSessionSnapshot, SidebarPanelContextV6, SidebarPanelContributionV6 } from "../../../plugin-api";
import { testCallbackHost } from "./callbackHost.testSupport";
import { PluginRegistry } from "./registry";
import type { PiWebPlugin } from "./types";

const context = {
  machine: { id: "remote", name: "Remote", kind: "remote" } as const,
  state: { selectedProject: { id: "demo", name: "Demo", path: "/demo" } },
  startSession: vi.fn(() => Promise.resolve()),
  openRowActions: vi.fn(),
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

it("binds activity, order and change notifications to the panel's machine and ends them with its mount", async () => {
  const session: PluginSessionSnapshot = {
    id: "session", cwd: "/demo", archived: false, archivedAt: null, pinned: false, runtime: "idle", created: null, modified: null,
  };
  const listeners = new Set<(change: PluginCatalogChange) => void>();
  const load = vi.fn(() => Promise.resolve());
  const loadedIds = vi.fn(() => ["session"]);
  const sessionAttention = vi.fn(() => ({ unread: true, activity: "working" as const }));
  const registry = new PluginRegistry({ callbackHost: {
    ...testCallbackHost(), sessionAttention, navigationOrder: { load, loadedIds },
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
  expect(mountSignal?.aborted).toBe(false);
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

  const kept = vi.fn();
  machine.onCatalogChange(vi.fn())();
  machine.onCatalogChange(kept);
  expect(listeners.size).toBe(1);
  for (const listener of listeners) listener({ kind: "sessions", sessionId: session.id });
  expect(kept).toHaveBeenCalledExactlyOnceWith({ kind: "sessions", sessionId: session.id });

  mount.abort();
  expect(mountSignal?.aborted).toBe(true);
  expect(listeners.size).toBe(0);
  expect(() => machine.sessions.attention(session)).toThrow(expect.objectContaining({ name: "AbortError" }));
  await expect(machine.order.load(pins)).rejects.toMatchObject({ name: "AbortError" });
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

import { html } from "lit";
import { expect, it, vi } from "vitest";
import type { SidebarPanelContext, SidebarPanelContribution } from "../../../plugin-api";
import { PluginRegistry } from "./registry";
import type { PiWebPlugin } from "./types";

it("exposes active sidebar panels with machine-bound discovery, but never as route tools", async () => {
  let enabled = true;
  const registry = new PluginRegistry({ isContributionEnabled: () => enabled });
  const template = html`Alternate sidebar`;
  const render = vi.fn<(context: SidebarPanelContext) => typeof template>(() => template);
  await registry.register({ id: "alternate", plugin: sidebarPlugin({ id: "browse", title: "Browse", render }) });

  const [panel] = registry.getSidebarPanels("remote");
  expect(panel?.id).toBe("alternate:browse");
  expect(registry.resolveWorkspacePanelRouteId("alternate:browse", "remote")).toBeUndefined();
  const context = {
    machine: { id: "remote", name: "Remote", kind: "remote" } as const,
    selection: { selectedProject: { id: "demo", name: "Demo", path: "/demo" } },
    navigate: vi.fn(() => Promise.resolve()),
    requestRender: vi.fn(),
  };
  expect(panel?.render(context)).toBe(template);
  const invocation = render.mock.calls[0]?.[0];
  expect(invocation).toMatchObject(context);
  expect(invocation?.catalog.machineId).toBe("remote");

  enabled = false;
  expect(registry.getSidebarPanels("remote")).toEqual([]);
  expect(panel?.render(context)).toBeUndefined();
  expect(render).toHaveBeenCalledOnce();
  enabled = true;
  await registry.dispose();
  expect(registry.getSidebarPanels("remote")).toEqual([]);
  expect(panel?.render(context)).toBeUndefined();
  expect(render).toHaveBeenCalledOnce();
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
  { apiVersion: 4, title: "Browse", message: "Sidebar panel contributions require browser API v5" },
  { apiVersion: 5, title: " ", message: "Sidebar panels in alternate need an ID, a non-empty title, and a render callback" },
] as const)("does not publish an invalid sidebar contribution ($message)", async ({ apiVersion, title, message }) => {
  const registry = new PluginRegistry();
  const plugin = sidebarPlugin({ id: "browse", title: "Browse", render: () => html`` }, { id: "invalid", title, render: () => html`` });
  await expect(registry.register({ id: "alternate", plugin: { ...plugin, apiVersion } })).rejects.toMatchObject({ phase: "validate", message });
  expect(registry.getSidebarPanels("local")).toEqual([]);
  expect(registry.hasPlugin("alternate")).toBe(false);
  await registry.dispose();
});

function sidebarPlugin(...sidebarPanels: SidebarPanelContribution[]): PiWebPlugin {
  return { apiVersion: 5, name: "Alternate", activate: () => ({ contributions: { sidebarPanels } }) };
}

// @vitest-environment happy-dom

import type { SidebarNavigationLists, SidebarNavigationListSection, SidebarPanelContext } from "@jmfederico/pi-web/plugin-api";
import { html, LitElement, nothing, render, svg } from "lit";
import { afterEach, expect, it, vi } from "vitest";
import { LocalizationService } from "../../src/client/src/localization/service.js";
import { createPluginLocalization } from "../../src/client/src/plugins/localization.js";
import plugin from "./pi-web-plugin.js";

const legacyKey = "pi-web:navigation-section-sizes:v1";
const heightsKey = "pi-web:standard-sidebar:section-heights:v1";
const pluginId = "standard-sidebar";
let lifetime: AbortController | undefined;

afterEach(() => {
  document.body.replaceChildren();
  lifetime?.abort();
  lifetime = undefined;
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("uses host order and renders handles only after visible expanded desktop lists", async () => {
  localStorage.setItem(legacyKey, JSON.stringify({ version: 1, projects: 180, workspaces: 220 }));
  const { root, update } = await mount();
  const sequence = () => [...root.querySelectorAll("[data-section], [aria-controls]")].map((element) =>
    element.hasAttribute("data-section") ? element.id : `handle:${required(element.getAttribute("aria-controls"))}`);
  expect(sequence()).toEqual(["navigation-projects", "handle:navigation-projects", "navigation-workspaces", "handle:navigation-workspaces", "navigation-sessions"]);
  const heights = () => [...root.querySelectorAll("[data-section]")].map((element) => element.getAttribute("data-height"));
  expect([...root.querySelectorAll("[data-section]")].map((element) => element.getAttribute("data-order"))).toEqual(["host", "host", "host"]);
  expect(heights()).toEqual(["180", "220", null]);

  await update({ compact: true });
  expect(sequence()).toEqual(["navigation-projects", "navigation-workspaces", "navigation-sessions"]);
  expect(heights()).toEqual([null, null, null]);
  expect(localStorage.getItem(heightsKey)).toBeNull();

  await update({ visible: (section) => section !== "workspaces" });
  expect(sequence()).toEqual(["navigation-projects", "handle:navigation-projects", "navigation-sessions"]);
  await update({ collapsed: (section) => section === "projects" });
  expect(sequence()).toEqual(["navigation-projects", "navigation-workspaces", "handle:navigation-workspaces", "navigation-sessions"]);
  expect(heights()).toEqual([null, "220", null]);
  await update();
  expect(heights()).toEqual(["180", "220", null]);
});

it("measures the lists against the space available to sessions and observes replacements and reconnects", async () => {
  const observers: LayoutObserver[] = [];
  class LayoutObserver implements ResizeObserver {
    readonly targets = new Set<Element>();
    constructor(private readonly callback: ResizeObserverCallback) { observers.push(this); }
    observe(target: Element): void { this.targets.add(target); }
    unobserve(target: Element): void { this.targets.delete(target); }
    disconnect(): void { this.targets.clear(); }
    notify(): void { this.callback([], this); }
  }
  vi.stubGlobal("ResizeObserver", LayoutObserver);
  const { body, panel, root, handle, update } = await mount();
  const widget = (section: SidebarNavigationListSection) => required(root.querySelector(`#navigation-${section}`));
  const projects = widget("projects");
  const workspaces = widget("workspaces");
  const sessions = widget("sessions");
  const observer = required(observers.find((item) => item.targets.has(projects)));
  expect(observer.targets).toEqual(new Set([projects, workspaces, sessions]));
  function measure(element: Element, height: number) {
    vi.spyOn(element, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 400, height));
  }
  measure(projects, 120);
  measure(workspaces, 80);
  measure(sessions, 300);
  observer.notify();
  await panel.updateComplete;
  expect(handle("projects")).toMatchObject({ height: 120, maxHeight: 376 });
  expect(handle("workspaces")).toMatchObject({ height: 80, maxHeight: 336 });

  await update({ visible: (section) => section !== "workspaces" });
  expect(observer.targets.has(workspaces)).toBe(false);
  await update();
  const replacement = widget("workspaces");
  expect(replacement).not.toBe(workspaces);
  expect(observer.targets.has(replacement)).toBe(true);
  measure(replacement, 140);
  observer.notify();
  await panel.updateComplete;
  expect(handle("workspaces")).toMatchObject({ height: 140, maxHeight: 396 });

  body.remove();
  expect(observer.targets.size).toBe(0);
  document.body.append(body);
  await panel.updateComplete;
  const reconnected = required(observers.find((item) => item.targets.has(replacement)));
  expect(reconnected).not.toBe(observer);
});

it("persists independent resize and reset operations without reviving the legacy heights", async () => {
  const legacy = JSON.stringify({ version: 1, projects: 120, workspaces: 240 });
  localStorage.setItem(legacyKey, legacy);
  const initial = await mount();
  initial.handle("projects").resize(-5);
  initial.handle("workspaces").resize(9000.6);
  await initial.panel.updateComplete;
  expect(JSON.parse(localStorage.getItem(heightsKey) ?? "null")).toEqual({ version: 1, projects: 44, workspaces: 9001 });
  initial.handle("projects").resize(NaN);
  initial.handle("workspaces").resize(Infinity);
  initial.body.remove();

  const restored = await mount();
  expect(restored.height("projects")).toBe("44");
  expect(restored.height("workspaces")).toBe("9001");
  restored.handle("projects").reset();
  await restored.panel.updateComplete;
  expect(restored.height("projects")).toBeNull();
  expect(restored.height("workspaces")).toBe("9001");
  restored.handle("workspaces").reset();
  await restored.panel.updateComplete;
  restored.body.remove();

  const reset = await mount();
  expect(reset.height("projects")).toBeNull();
  expect(reset.height("workspaces")).toBeNull();
  expect(localStorage.getItem(legacyKey)).toBe(legacy);
});

it("can resize and reset in memory when writing storage fails", async () => {
  const { height, handle, panel } = await mount();
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("Storage blocked"); });
  handle("projects").resize(180.6);
  await panel.updateComplete;
  expect(height("projects")).toBe("181");
  handle("projects").reset();
  await panel.updateComplete;
  expect(height("projects")).toBeNull();
});

it("passes default and explicit focus targets to the stock widgets even from a second bundle copy", async () => {
  const { body, context, focus, update } = await mount();
  expect(await focus(body)).toBe(true);
  expect(context.navigationLists.focus).toHaveBeenLastCalledWith("projects", expect.any(HTMLElement));
  await update({}, { selectedSession: { id: "session", cwd: "/repo", archived: false, pending: false } });
  expect(await focus(body)).toBe(true);
  expect(context.navigationLists.focus).toHaveBeenLastCalledWith("sessions", expect.any(HTMLElement));

  // Re-evaluate the package module, but retain the first copy's browser custom-element registration.
  vi.resetModules();
  const { focusStandardSidebar } = await import("./StandardSidebar.js");
  expect(await focusStandardSidebar(body, "workspaces")).toBe(true);
  expect(context.navigationLists.focus).toHaveBeenLastCalledWith("workspaces", expect.any(HTMLElement));
});

type ResizeOptions = Parameters<SidebarNavigationLists["renderResizeHandle"]>[0];

async function mount() {
  const service = new LocalizationService();
  lifetime ??= new AbortController();
  const signal = lifetime.signal;
  const context = {
    machine: { id: "local", name: "Local", kind: "local" },
    catalog: { version: 1, machineId: "local", projects: { list: unexpected, get: unexpected }, workspaces: { list: unexpected, get: unexpected }, sessions: { list: unexpected, get: unexpected } },
    selection: {},
    navigate: unexpected,
    requestRender: vi.fn(),
    navigationLists: {
      compact: false,
      visible: () => true,
      collapsed: () => false,
      render: (section, options) => html`<div id=${options?.id} data-section=${section} data-order=${options?.order} data-height=${options?.height ?? nothing}></div>`,
      focus: vi.fn<SidebarNavigationLists["focus"]>((section, container) => Promise.resolve(container.querySelector(`:scope > #navigation-${section}`) !== null)),
      renderResizeHandle: (handle) => {
        handles.set(handle.controls, handle);
        return html`<button aria-controls=${handle.controls}>${handle.label}</button>`;
      },
    },
  } satisfies SidebarPanelContext;
  const handles = new Map<string, ResizeOptions>();
  const activation = plugin.activate({ apiVersion: 5, pluginId, runtimePluginId: pluginId, html, svg, signal, lifetimeSignal: signal,
    localization: createPluginLocalization(service, pluginId, pluginId, signal),
  });
  const contribution = required(activation.contributions.sidebarPanels[0]);
  const body = document.createElement("div");
  document.body.append(body);
  render(contribution.render(context), body);
  const panel = body.querySelector("pi-web-standard-sidebar");
  if (!(panel instanceof LitElement)) throw new Error("Missing Standard sidebar");
  await panel.updateComplete;
  const root = required(panel.shadowRoot);
  return {
    body, panel, root, context, focus: contribution.focus,
    height: (section: SidebarNavigationListSection) => required(root.querySelector(`#navigation-${section}`)).getAttribute("data-height"),
    handle: (section: SidebarNavigationListSection) => required(handles.get(`navigation-${section}`)),
    update: async (lists: Partial<SidebarNavigationLists> = {}, selection: SidebarPanelContext["selection"] = {}) => {
      render(contribution.render({ ...context, selection, navigationLists: { ...context.navigationLists, ...lists } }), body);
      await panel.updateComplete;
    },
  };
}

function unexpected(): Promise<never> {
  throw new Error("Unexpected catalog or navigation call");
}

function required<T>(value: T | null | undefined): T {
  if (value == null) throw new Error("Missing sidebar fixture element");
  return value;
}

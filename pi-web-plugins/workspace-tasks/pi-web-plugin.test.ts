// @vitest-environment happy-dom

import { activationServices, workspaceHelpers } from "../../test-fixtures/pluginHelpers";
import type { PluginCapability, WorkspacePanelContextV6 } from "@jmfederico/pi-web/plugin-api";
import { html, render, svg } from "lit";
import { afterEach, describe, expect, it, vi } from "vitest";
import plugin from "./pi-web-plugin.js";
import { LocalizationService } from "../../src/client/src/localization/service.js";
import { createPluginLocalization } from "../../src/client/src/plugins/localization.js";
import { createTasksLocalization } from "./tasksLocalization.js";
import { defineTasksPanelElement, PiWebTasksPanel, tasksPanelTagName } from "./tasksPanelElement.js";

let workspaceSequence = 0;
const lifetimes: AbortController[] = [];

function localizationFixture(development = false) {
  const service = new LocalizationService({ development, preferences: { language: "en", formatLocale: "de-DE" } });
  const lifetime = new AbortController();
  lifetimes.push(lifetime);
  const localization = createPluginLocalization(service, "workspace-tasks", "remote.workspace-tasks", lifetime.signal);
  return { service, lifetime, localization };
}

afterEach(() => {
  document.body.replaceChildren();
  for (const lifetime of lifetimes.splice(0)) lifetime.abort();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function required<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("Expected panel element or contribution");
  return value;
}

function activate(localization = localizationFixture().localization) {
  return plugin.activate({
    apiVersion: 6, ...activationServices, pluginId: "workspace-tasks", runtimePluginId: "remote.workspace-tasks",
    html, svg, localization, signal: new AbortController().signal, lifetimeSignal: new AbortController().signal,
  });
}

function workspaceContext() {
  const workspaceId = `workspace-${String(++workspaceSequence)}`;
  const helpers = workspaceHelpers("remote.workspace-tasks", { machineId: "local", projectId: "project", workspaceId }, new AbortController().signal);
  return {
    machine: { id: "local", name: "Local", kind: "local" },
    workspace: { id: workspaceId, projectId: "project", path: "/repo", label: "main", isMain: true },
    helpers: {
      ...helpers,
      files: {
        ...helpers.files,
        readFile: vi.fn().mockResolvedValue({
          content: JSON.stringify({ version: 1, tasks: [{ id: "build", title: "Build <app>", command: "npm run build", confirm: true }] }),
          truncated: false, binary: false,
        }),
      },
      requestRender: vi.fn(),
      terminal: { open: vi.fn(), runCommand: vi.fn<NonNullable<typeof helpers.terminal>["runCommand"]>() },
    },
    state: {},
    navigation: { contributionId: "remote.workspace-tasks:workspace.tasks", query: {}, set: vi.fn(), patch: vi.fn() },
  } satisfies WorkspacePanelContextV6;
}

function createPanel(translations = createTasksLocalization(localizationFixture().localization)): PiWebTasksPanel {
  defineTasksPanelElement();
  const panel = document.createElement(tasksPanelTagName);
  if (!(panel instanceof PiWebTasksPanel)) throw new Error("Expected Tasks panel");
  panel.translations = translations;
  return panel;
}

function root(panel: Element): ShadowRoot {
  return required(panel.shadowRoot);
}

function button(panel: Element, selector: string): HTMLButtonElement {
  return required(root(panel).querySelector<HTMLButtonElement>(selector));
}

it("reloads an edited task list once per mount, leaving the panel alone for unrelated changes", async () => {
  const panel = createPanel();
  const base = workspaceContext();
  const mount = new AbortController();
  const watch = vi.fn<(typeof base)["helpers"]["onWorkspaceInvalidation"]>(() => () => undefined);
  const context = { ...base, workspace: { ...base.workspace, id: "watched" }, helpers: { ...base.helpers, mountSignal: mount.signal, onWorkspaceInvalidation: watch } };
  panel.context = context;
  document.body.append(panel);
  await vi.waitFor(() => { expect(button(panel, "[data-task-id]").textContent).toBe("Run"); });
  panel.context = { ...context };
  expect(watch).toHaveBeenCalledOnce();
  expect(watch.mock.calls[0]?.[1]?.signal).toBe(mount.signal);
  const before = button(panel, "[data-task-id]");
  const event = { reason: "agent-activity" as const, resources: ["workspace.files" as const] };
  await watch.mock.calls[0]?.[0](event);
  expect(button(panel, "[data-task-id]")).toBe(before);
  context.helpers.files.readFile.mockResolvedValue({ content: JSON.stringify({ version: 1, tasks: [{ id: "lint", title: "Lint", command: "npm run lint" }] }), truncated: false, binary: false });
  await watch.mock.calls[0]?.[0](event);
  expect(button(panel, "[data-task-id]").dataset["taskId"]).toBe("lint");
  panel.context = { ...context, helpers: { ...context.helpers, mountSignal: new AbortController().signal } };
  expect(watch).toHaveBeenCalledTimes(2);
});

it("does not cache a task list that changed while it was being read", async () => {
  const panel = createPanel();
  const base = workspaceContext();
  const watch = vi.fn<(typeof base)["helpers"]["onWorkspaceInvalidation"]>(() => () => undefined);
  const file = (id: string) => ({ content: JSON.stringify({ version: 1, tasks: [{ id, title: id, command: id }] }), truncated: false, binary: false });
  let finishOld: (value: ReturnType<typeof file>) => void = () => undefined;
  base.helpers.files.readFile.mockReturnValueOnce(new Promise((resolve) => { finishOld = resolve; })).mockResolvedValue(file("new"));
  panel.context = { ...base, helpers: { ...base.helpers, mountSignal: new AbortController().signal, onWorkspaceInvalidation: watch } };
  document.body.append(panel);
  await watch.mock.calls[0]?.[0]({ reason: "mutation", resources: ["workspace.files"] });
  finishOld(file("old"));
  await vi.waitFor(() => { expect(button(panel, "[data-task-id]").dataset["taskId"]).toBe("new"); });
  await Promise.resolve();
  expect(button(panel, "[data-task-id]").dataset["taskId"]).toBe("new");
});

it("ignores a closed panel's late read once its successor has read the list again", async () => {
  const base = workspaceContext();
  const watch = vi.fn<(typeof base)["helpers"]["onWorkspaceInvalidation"]>(() => () => undefined);
  const file = (id: string) => ({ content: JSON.stringify({ version: 1, tasks: [{ id, title: id, command: id }] }), truncated: false, binary: false });
  base.helpers.files.readFile.mockResolvedValue(file("current"));
  const mount = () => {
    const panel = createPanel();
    panel.context = { ...base, helpers: { ...base.helpers, mountSignal: new AbortController().signal, onWorkspaceInvalidation: watch } };
    document.body.append(panel);
    return panel;
  };
  const event = { reason: "mutation" as const, resources: ["workspace.files" as const] };
  const closed = mount();
  await vi.waitFor(() => { expect(button(closed, "[data-task-id]").dataset["taskId"]).toBe("current"); });
  let finishLate: (value: ReturnType<typeof file>) => void = () => undefined;
  base.helpers.files.readFile.mockReturnValueOnce(new Promise((resolve) => { finishLate = resolve; }));
  const late = watch.mock.calls[0]?.[0](event);
  closed.remove();
  const open = mount();
  await watch.mock.calls[1]?.[0](event);
  finishLate(file("intermediate"));
  await late;
  expect(button(open, "[data-task-id]").dataset["taskId"]).toBe("current");
});

it("disables terminal commands until a provider is available for this workspace", async () => {
  const panel = createPanel();
  const context = workspaceContext();
  const { terminal, ...helpers } = context.helpers;
  panel.context = { ...context, helpers };
  document.body.append(panel);
  await vi.waitFor(() => { expect(button(panel, "[data-task-id]").disabled).toBe(true); });
  expect(button(panel, "[data-open-terminal]").disabled).toBe(true);
  panel.context = context;
  expect(button(panel, "[data-task-id]").disabled).toBe(false);
  button(panel, "[data-open-terminal]").click();
  expect(terminal.open).toHaveBeenCalledOnce();
});

describe("Workspace Tasks localization", () => {
  it("keeps metadata, confirmation, status, and child controls live without translating user content", async () => {
    const { service, localization } = localizationFixture(true);
    const instance = activate(localization);
    const contribution = required(instance.contributions.workspacePanels[0]);
    const action = required(instance.contributions.actions[0]);
    const context = workspaceContext();
    const container = document.createElement("div");
    document.body.append(container);
    render(contribution.render(context), container);
    const panel = required(container.querySelector(tasksPanelTagName));
    await vi.waitFor(() => { expect(button(panel, "[data-task-id]").textContent).toBe("Run"); });
    service.registerCatalog({ id: "tasks-fr", namespace: "plugin:workspace-tasks:tasks", locale: "fr", load: () => Promise.resolve({
      tasks: "Tâches", openTasks: "Ouvrir les tâches", workspace: "Espace", openDescription: "Configurer {path}.",
      refresh: "Actualiser", run: "Exécuter", cancelled: "Annulé : {title}.",
      confirm: "Exécuter {title} ?\n\n{command}", loaded: "{count, plural, one {# tâche chargée} other {# tâches chargées}}.",
    }) });
    await service.setPreferences({ ...service.preferences, language: "fr" });
    expect(contribution.title).toBe("Tâches");
    expect(action.title).toBe("Ouvrir les tâches");
    expect(action.group).toBe("Espace");
    expect(action.description).toBe("Configurer .pi-web/tasks.json.");
    expect(button(panel, "[data-refresh-config]").textContent).toBe("Actualiser");
    expect(button(panel, "[data-task-id]").textContent).toBe("Exécuter");
    const confirm = vi.fn(() => false);
    vi.stubGlobal("confirm", confirm);
    button(panel, "[data-task-id]").click();
    expect(confirm).toHaveBeenCalledWith("Exécuter Build <app> ?\n\nnpm run build");
    expect(root(panel).textContent).toContain("Annulé : Build <app>.");
    await service.setPreferences({ ...service.preferences, language: "en" });
    expect(root(panel).textContent).toContain("Cancelled Build <app>.");
    button(panel, "[data-refresh-config]").click();
    await vi.waitFor(() => { expect(root(panel).textContent).toContain("Loaded 1 task."); });
    await service.setPreferences({ ...service.preferences, language: "fr" });
    expect(root(panel).textContent).toContain("1 tâche chargée.");
    for (const language of ["en-XA", "ar-XB"]) {
      await service.setPreferences({ ...service.preferences, language });
      expect(button(panel, "[data-task-id]").textContent).not.toBe("Run");
      expect(root(panel).textContent).toContain("Build <app>");
      expect(root(panel).textContent).toContain("npm run build");
      expect(root(panel).textContent).toContain(".pi-web/tasks.json");
      expect(root(panel).querySelector("app")).toBeNull();
    }
    expect(service.direction).toBe("rtl");
  });

  it("retranslates cached frontend diagnostics and preserves backend failure text", async () => {
    const { service, localization } = localizationFixture();
    const translations = createTasksLocalization(localization);
    const panel = createPanel(translations);
    const context = workspaceContext();
    context.helpers.files.readFile.mockResolvedValue({ content: JSON.stringify({ version: 1, tasks: [{ id: "bad id" }] }), truncated: false, binary: false });
    panel.context = context;
    document.body.append(panel);
    await vi.waitFor(() => { expect(root(panel).textContent).toContain("Task 1 id must match ^[a-z][a-z0-9.-]*$"); });
    service.registerCatalog({ id: "issues-fr", namespace: "plugin:workspace-tasks:tasks", locale: "fr", load: () => Promise.resolve({
      unavailable: "Chargement impossible.", taskId: "Identifiant {index, number} : {pattern}",
      readError: "Lecture de {path} impossible : {error}",
    }) });
    await service.setPreferences({ ...service.preferences, language: "fr" });
    expect(root(panel).textContent).toContain("Chargement impossible.");
    expect(root(panel).textContent).toContain("Identifiant 1 : ^[a-z][a-z0-9.-]*$");
    expect(context.helpers.files.readFile).toHaveBeenCalledOnce();
    context.helpers.files.readFile.mockRejectedValue(new Error("<img src=x> backend failure"));
    button(panel, "[data-refresh-config]").click();
    await vi.waitFor(() => { expect(root(panel).textContent).toContain("Lecture de .pi-web/tasks.json impossible : <img src=x> backend failure"); });
    expect(root(panel).querySelector("img")).toBeNull();
  });

  it("does not request a render when the plugin stops during a config read", async () => {
    const lifetime = new AbortController();
    const context = workspaceContext();
    const panel = createPanel();
    panel.context = { ...context, helpers: { ...context.helpers, signal: lifetime.signal } };
    document.body.append(panel);
    expect(context.helpers.files.readFile).toHaveBeenCalledOnce();
    lifetime.abort();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(context.helpers.requestRender).not.toHaveBeenCalled();
  });

  it("cleans up, replaces and reconnects child localization subscriptions", async () => {
    const first = localizationFixture();
    const panel = createPanel(createTasksLocalization(first.localization));
    const context = workspaceContext();
    panel.context = context;
    document.body.append(panel);
    await vi.waitFor(() => { expect(button(panel, "[data-task-id]").textContent).toBe("Run"); });
    // Observe cleanup through behavior: detached DOM must not re-render on locale changes.
    panel.remove();
    const detachedButton = button(panel, "[data-task-id]");
    first.service.registerCatalog({ id: "first-fr", namespace: "plugin:workspace-tasks:tasks", locale: "fr", load: () => Promise.resolve({ run: "Premier" }) });
    await first.service.setPreferences({ language: "fr", formatLocale: "de-DE" });
    expect(button(panel, "[data-task-id]")).toBe(detachedButton);
    expect(detachedButton.textContent).toBe("Run");
    document.body.append(panel);
    expect(button(panel, "[data-task-id]").textContent).toBe("Premier");
    const second = localizationFixture();
    panel.translations = createTasksLocalization(second.localization);
    await second.service.ready;
    const replacementButton = button(panel, "[data-task-id]");
    await first.service.setPreferences({ language: "en", formatLocale: "en" });
    expect(button(panel, "[data-task-id]")).toBe(replacementButton);
  });
});

describe("Workspace Tasks stylesheet integration", () => {
  it("requires v1 and registers the rendered panel for shared UI with activation-local ownership", () => {
    const requirement = required(plugin.requires.find(({ id }) => id === "stylesheet-integration"));
    expect(plugin.requires).toEqual([requirement]);
    expect(requirement).toMatchObject({ pluginId: "pi-web", id: "stylesheet-integration", version: 1 });
    const release = vi.fn();
    const integration = { registerRoot: vi.fn(() => release), createController: vi.fn(), subscribe: vi.fn(() => vi.fn()) };
    for (const value of [null, undefined, {}, { ...integration, registerRoot: undefined }, { ...integration, createController: undefined }, { ...integration, subscribe: undefined }]) {
      expect(() => requirement.parse(value)).toThrow("Stylesheet integration capability v1");
    }
    const instance = activate();
    const requests = vi.fn();
    instance.start({ signal: new AbortController().signal, capabilities: {
      resolve<Value>(token: PluginCapability<Value>): Value {
        requests(token);
        return token.parse(integration);
      },
    } });
    expect(requests).toHaveBeenCalledExactlyOnceWith(requirement);
    const container = document.createElement("div");
    document.body.append(container);
    render(required(instance.contributions.workspacePanels[0]).render(workspaceContext()), container);
    const panel = required(container.querySelector(tasksPanelTagName));
    expect(integration.registerRoot).toHaveBeenCalledExactlyOnceWith(root(panel), { sharedUi: true });
    // Another activation must not inherit the first instance's integration.
    render(required(activate().contributions.workspacePanels[0]).render(workspaceContext()), container);
    expect(release).toHaveBeenCalledOnce();
    expect(integration.registerRoot).toHaveBeenCalledOnce();
  });

  it("releases and replaces root registrations without rebuilding content or listeners", async () => {
    const panel = createPanel();
    const release = vi.fn();
    const integration = { registerRoot: vi.fn(() => release), createController: vi.fn(), subscribe: vi.fn(() => vi.fn()) };
    panel.stylesheetIntegration = integration;
    expect(integration.registerRoot).not.toHaveBeenCalled();
    const context = workspaceContext();
    panel.context = context;
    document.body.append(panel);
    expect(integration.registerRoot).toHaveBeenCalledExactlyOnceWith(root(panel), { sharedUi: true });
    await vi.waitFor(() => { expect(button(panel, "[data-task-id]").textContent).toBe("Run"); });
    const open = button(panel, "[data-open-terminal]");
    const viewer = required(root(panel).querySelector(".viewer"));
    panel.stylesheetIntegration = integration;
    expect(integration.registerRoot).toHaveBeenCalledOnce();
    const releaseReplacement = vi.fn();
    const replacement = { ...integration, registerRoot: vi.fn(() => releaseReplacement) };
    panel.stylesheetIntegration = replacement;
    expect(release).toHaveBeenCalledOnce();
    expect(replacement.registerRoot).toHaveBeenCalledExactlyOnceWith(root(panel), { sharedUi: true });
    expect(button(panel, "[data-open-terminal]")).toBe(open);
    expect(root(panel).querySelector(".viewer")).toBe(viewer);
    open.click();
    expect(context.helpers.terminal.open).toHaveBeenCalledOnce();
    panel.remove();
    expect(releaseReplacement).toHaveBeenCalledOnce();
    document.body.append(panel);
    expect(replacement.registerRoot).toHaveBeenCalledTimes(2);
    expect(replacement.registerRoot).toHaveBeenLastCalledWith(root(panel), { sharedUi: true });
  });

  it("preserves refresh, confirmation, dispatch disabling, and terminal events on native UI controls", async () => {
    const context = workspaceContext();
    let rejectRun: (reason: Error) => void = () => { throw new Error("No task dispatched"); };
    context.helpers.terminal.runCommand.mockImplementation(() => new Promise((_resolve, reject) => { rejectRun = reject; }));
    const confirm = vi.fn(() => false);
    vi.stubGlobal("confirm", confirm);
    const panel = createPanel();
    panel.context = context;
    document.body.append(panel);
    expect(button(panel, "[data-refresh-config]").disabled).toBe(true);
    await vi.waitFor(() => { expect(button(panel, "[data-refresh-config]").disabled).toBe(false); });
    expect(root(panel).textContent).toContain("Build <app>");
    expect(root(panel).querySelector("app")).toBeNull();
    button(panel, "[data-task-id]").click();
    expect(confirm).toHaveBeenCalledWith("Run Build <app>?\n\nnpm run build");
    expect(context.helpers.terminal.runCommand).not.toHaveBeenCalled();
    expect(root(panel).textContent).toContain("Cancelled Build <app>.");
    confirm.mockReturnValue(true);
    button(panel, "[data-task-id]").click();
    expect(button(panel, "[data-task-id]").disabled).toBe(true);
    expect(button(panel, "[data-task-id]").textContent).toBe("Dispatching…");
    expect(context.helpers.terminal.runCommand).toHaveBeenCalledExactlyOnceWith({
      title: "Build <app>", command: "npm run build", open: true,
      metadata: { "pi.plugin": "workspace-tasks", "task.id": "build" },
    });
    rejectRun(new Error("Terminal unavailable"));
    await vi.waitFor(() => { expect(button(panel, "[data-task-id]").disabled).toBe(false); });
    expect(root(panel).textContent).toContain("Terminal unavailable");
    button(panel, "[data-refresh-config]").click();
    expect(button(panel, "[data-refresh-config]").disabled).toBe(true);
    await vi.waitFor(() => { expect(root(panel).textContent).toContain("Loaded 1 task."); });
    expect(context.helpers.files.readFile).toHaveBeenCalledTimes(2);
    button(panel, "[data-open-terminal]").click();
    expect(context.helpers.terminal.open).toHaveBeenCalledOnce();
  });
});

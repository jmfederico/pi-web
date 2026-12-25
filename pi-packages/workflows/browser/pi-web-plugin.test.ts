// @vitest-environment happy-dom
import { machineHelpers } from "../../../test-fixtures/pluginHelpers";
import type { JsonValue, PluginCatalog, PluginPeerRequestOptions, PluginRuntimeContextV6, PluginSelectionService } from "@jmfederico/pi-web/plugin-api";
import { afterEach, describe, expect, it, vi } from "vitest";
import plugin from "./pi-web-plugin.js";
import { LocalizationService } from "../../../src/client/src/localization/service.js";
import { createPluginLocalization } from "../../../src/client/src/plugins/localization.js";
import { requirePluginBackendOperation } from "../../../src/shared/pluginBackendProtocol.js";

const prepared = { workspaceId: "main-tree", workspacePath: "/repo", branches: ["main", "origin/main", "feature"], defaultBase: "main", manual: { startingRefs: ["refs/heads/main", "refs/remotes/origin/main"] } };
const disposals: (() => void)[] = [];
afterEach(() => { for (const dispose of disposals.splice(0)) dispose(); document.body.replaceChildren(); vi.restoreAllMocks(); });

function setup(request = vi.fn<(operation: string, input: JsonValue, options?: PluginPeerRequestOptions) => Promise<JsonValue>>((operation) => Promise.resolve(operation === "prepare" ? prepared : { workspaceId: "main-tree", sessionId: "fresh-session" })), selection?: PluginSelectionService) {
  const lifetime = new AbortController();
  const service = new LocalizationService({ development: true, preferences: { language: "en", formatLocale: "en-US" } });
  const localization = createPluginLocalization(service, "workflows", "@jmfederico/pi-web-workflows", lifetime.signal);
  const activation = plugin.activate({ lifetimeSignal: lifetime.signal, localization, selection: selection ?? { getSnapshot: () => ({}), subscribe: () => () => undefined } });
  const releaseStyles = vi.fn();
  const registerRoot = vi.fn(() => releaseStyles);
  activation.start({
    capabilities: { resolve: capability => capability.parse({ registerRoot, createController: vi.fn(), subscribe: vi.fn() }) },
    signal: lifetime.signal,
  });
  disposals.push(() => { activation.dispose(); lifetime.abort(); });
  const [action, manualAction] = activation.contributions.actions;
  if (!action || !manualAction) throw new Error("Worktree actions missing");
  const listWorkspaces = vi.fn<PluginCatalog["workspaces"]["list"]>().mockResolvedValue([]);
  const catalog: PluginCatalog = {
    version: 1, machineId: "remote",
    projects: { list: vi.fn(), get: vi.fn() },
    workspaces: { list: listWorkspaces, get: vi.fn() },
    sessions: { list: vi.fn(), get: vi.fn() },
  };
  const forScope = vi.fn(() => ({
    request: (...[operation, input, options]: Parameters<typeof request>) => request(requirePluginBackendOperation(operation), input, options),
    openChannel: vi.fn(),
  }));
  const helpers = machineHelpers("workflows", { machineId: "remote", projectId: "project" }, lifetime.signal);
  const context = {
    state: { mainView: "workspace", selectedProject: { id: "project", name: "Example", path: "/repo" }, selectedWorkspace: { id: "feature-tree", projectId: "project", label: "Feature", path: "/repo-feature", isMain: false } },
    helpers: {
      ...helpers,
      navigate: vi.fn(() => Promise.resolve()),
      prompt: { insertText: vi.fn(), getText: () => "existing draft", getSelection: () => null, setChip: vi.fn(), removeChip: vi.fn() },
      machine: {
        ...helpers.machine, catalog, backend: { machineId: "remote", forScope },
        projects: {
          machineId: "remote", listProjects: vi.fn(),
          suggestDirectories: vi.fn<(query: string) => Promise<{ path: string }[]>>().mockResolvedValue([]),
          getWorktreeFolder: vi.fn().mockResolvedValue({ path: "/repo-worktrees", configured: false }),
        },
      },
      selection: { ...helpers.selection, refreshProjectWorkspaces: vi.fn<() => Promise<void>>().mockResolvedValue(undefined) },
    },
  } satisfies PluginRuntimeContextV6;
  return { action, manualAction, activation, context, request, forScope, listWorkspaces, lifetime, service, localization, registerRoot, releaseStyles };
}
function root(): ShadowRoot {
  const shadow = document.body.firstElementChild?.shadowRoot;
  if (!shadow) throw new Error("Worktree dialog missing");
  return shadow;
}
function control<T extends Element>(selector: string, constructor: new () => T): T {
  const value = root().querySelector(selector);
  if (!(value instanceof constructor)) throw new Error(`Missing dialog control: ${selector}`);
  return value;
}
async function open(target: ReturnType<typeof setup>) {
  target.action.run(target.context);
  await vi.waitFor(() => { expect(control("#agent-fields", HTMLFieldSetElement).disabled).toBe(false); });
}
function submit() { control("form", HTMLFormElement).dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); }
function fill(selector: string, value: string) {
  const input = control(selector, HTMLInputElement);
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("Workflows worktree dialog", () => {
  it("registers shared UI styles for the dialog and releases them on close", async () => {
    const target = setup();
    await open(target);
    expect(target.registerRoot).toHaveBeenCalledExactlyOnceWith(root(), { sharedUi: true });
    control("#cancel", HTMLButtonElement).click();
    expect(target.releaseStyles).toHaveBeenCalledOnce();
  });

  it("updates live labels, validation and direction without replacing fields or repeating requests", async () => {
    const target = setup();
    const opener = document.createElement("button");
    document.body.append(opener);
    opener.focus();
    target.action.run(target.context);
    // The opener is deliberately outside the plugin host.
    const shadow = document.body.lastElementChild?.shadowRoot;
    if (!shadow) throw new Error("Worktree dialog missing");
    const base = shadow.querySelector<HTMLInputElement>("#starting-point");
    const description = shadow.querySelector<HTMLTextAreaElement>("#description");
    const form = shadow.querySelector<HTMLFormElement>("form");
    if (!base || !description || !form) throw new Error("Worktree fields missing");
    await vi.waitFor(() => { expect(shadow.querySelector<HTMLFieldSetElement>("#agent-fields")?.disabled).toBe(false); });
    base.value = "origin/main";
    description.value = "  ";
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    const englishError = shadow.querySelector("#error")?.textContent;
    description.value = "User purpose <script>";
    description.focus();
    await target.service.setPreferences({ language: "ar-XB", formatLocale: "ar-EG" });
    expect(target.action.title).not.toBe("New worktree: Ask an agent");
    expect(target.action.description).not.toBe("Describe the work in a new conversation in the main workspace");
    expect(target.action.group).not.toBe("Workflows");
    expect(target.action.disabledReason()).not.toBe("Select a project with the Workflows backend available first.");
    expect(document.body.lastElementChild?.getAttribute("dir")).toBe("rtl");
    expect(shadow.querySelector("#error")?.textContent).not.toBe(englishError);
    expect(shadow.querySelector("#starting-point")).toBe(base);
    expect(base.value).toBe("origin/main");
    expect(description.value).toBe("User purpose <script>");
    expect(shadow.activeElement).toBe(description);
    expect(target.request).toHaveBeenCalledTimes(1);
    shadow.querySelector<HTMLButtonElement>("#cancel")?.click();
    expect(document.activeElement).toBe(opener);
    await target.service.setPreferences({ language: "en", formatLocale: "en-US" });
    expect(shadow.querySelector("h2")?.textContent).not.toBe("New worktree");
  });

  it("localizes retained browser protocol errors but preserves identical backend diagnostics", async () => {
    const malformed = setup(vi.fn(() => Promise.resolve({ ...prepared, branches: 1 })));
    malformed.action.run(malformed.context);
    await vi.waitFor(() => { expect(control("#error", Element).textContent).toBe("Invalid branch list from Workflows."); });
    await malformed.service.setPreferences({ language: "en-XA", formatLocale: "en-US" });
    expect(control("#error", Element).textContent).not.toBe("Invalid branch list from Workflows.");
    malformed.activation.dispose();
    const backend = setup(vi.fn(() => Promise.reject(new Error("Invalid branch list from Workflows."))));
    backend.action.run(backend.context);
    await vi.waitFor(() => { expect(control("#error", Element).textContent).toBe("Invalid branch list from Workflows."); });
    await backend.service.setPreferences({ language: "ar-XB", formatLocale: "en-US" });
    expect(control("#error", Element).textContent).toBe("Invalid branch list from Workflows.");
    expect(control("#status", Element).textContent).not.toBe("Could not load worktree options.");
  });

  it("updates uncertain dispatch recovery live without permitting another dispatch", async () => {
    const target = setup(vi.fn((operation) => operation === "prepare" ? Promise.resolve(prepared) : Promise.reject(new Error("Backend <failure>"))));
    await open(target);
    control("#description", HTMLTextAreaElement).value = "Fix login";
    submit();
    await vi.waitFor(() => { expect(control("#cancel", Element).textContent).toBe("Close"); });
    await target.service.setPreferences({ language: "en-XA", formatLocale: "en-US" });
    expect(control("#error", Element).textContent).toContain("Backend <failure>");
    expect(control("#error", Element).querySelector("failure")).toBeNull();
    expect(control("#cancel", Element).textContent).not.toBe("Close");
    expect(control("#status", Element).textContent).not.toBe("Dispatch could not be confirmed.");
    submit();
    expect(target.request).toHaveBeenCalledTimes(2);
    expect(control("button[type=submit]", HTMLButtonElement).disabled).toBe(true);
  });

  it("works without a conversation, captures the project's machine, and preserves the composer", async () => {
    const target = setup();
    expect(target.action.enabled(target.context)).toBe(true);
    await open(target);
    expect(target.forScope).toHaveBeenCalledExactlyOnceWith({ kind: "project", projectId: "project" });
    expect(control("#starting-point", HTMLInputElement).value).toBe("HEAD");
    expect(Array.from(control("#branches", HTMLDataListElement).options, (option) => option.value)).toEqual(["HEAD", ...prepared.manual.startingRefs]);
    expect(control("#main-workspace", Element).textContent).toContain("/repo");
    expect(target.context.helpers.prompt.insertText).not.toHaveBeenCalled();
    control("#description", HTMLTextAreaElement).value = " Fix login redirects ";
    control("#starting-point", HTMLInputElement).value = "refs/remotes/origin/main";
    submit(); submit();
    await vi.waitFor(() => { expect(control("#status", Element).textContent).toContain("Conversation started"); });
    expect(target.context.helpers.navigate).not.toHaveBeenCalled();
    expect(control("#folder-hint", HTMLElement).hidden).toBe(true);
    const calls = target.request.mock.calls.filter(([operation]) => operation === "dispatch");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.slice(0, 2)).toEqual(["dispatch", { base: "refs/remotes/origin/main", description: "Fix login redirects" }]);
    expect(calls[0]?.[2]?.signal).toBeInstanceOf(AbortSignal);
    expect(control("#agent-fields", HTMLElement).hidden).toBe(true);
    control("#cancel", HTMLButtonElement).click();
    expect(document.body.children).toHaveLength(0);
    expect(target.context.helpers.navigate).not.toHaveBeenCalled();
    expect(target.context.helpers.prompt.insertText).not.toHaveBeenCalled();
  });

  it("requires a selected project and paired backend, not an empty Chat prompt", () => {
    const target = setup();
    expect(target.action.enabled({ ...target.context, state: {} })).toBe(false);
    const helpers = machineHelpers("unpaired", { machineId: "remote" }, target.lifetime.signal);
    expect(target.action.enabled({ state: target.context.state, helpers })).toBe(false);
    target.action.run({ ...target.context, state: {} });
    expect(target.request).not.toHaveBeenCalled();
    expect(document.body.children).toHaveLength(0);
  });

  it("rejects whitespace descriptions and lets Cancel close without dispatch", async () => {
    const target = setup();
    await open(target);
    control("#description", HTMLTextAreaElement).value = "  ";
    submit();
    expect(control("#error", Element).textContent).toContain("purpose or description");
    control("#cancel", HTMLButtonElement).click();
    expect(target.request).toHaveBeenCalledTimes(1);
    expect(document.body.children).toHaveLength(0);
  });

  it("shows preparation failures without admitting a session", async () => {
    const target = setup(vi.fn(() => Promise.reject(new Error("No main workspace"))));
    target.action.run(target.context);
    await vi.waitFor(() => { expect(control("#error", Element).textContent).toBe("No main workspace"); });
    expect(control("button[type=submit]", HTMLButtonElement).disabled).toBe(true);
    expect(target.context.helpers.navigate).not.toHaveBeenCalled();
  });

  it("does not offer blind retries after an uncertain dispatch failure", async () => {
    const target = setup(vi.fn((operation) => operation === "prepare" ? Promise.resolve(prepared) : Promise.reject(new Error("Connection lost"))));
    await open(target);
    control("#description", HTMLTextAreaElement).value = "Fix login";
    submit();
    await vi.waitFor(() => { expect(control("#error", Element).textContent).toContain("Check Sessions before trying again"); });
    expect(control("button[type=submit]", HTMLButtonElement).disabled).toBe(true);
    expect(control("#cancel", Element).textContent).toBe("Close");
    submit();
    expect(target.request).toHaveBeenCalledTimes(2);
  });

  it("uses the branch suggestions and configured parent even when manual creation is unavailable", async () => {
    const target = setup(vi.fn((operation) => Promise.resolve(operation === "prepare" ? { ...prepared, manual: null } : { workspaceId: "main-tree", sessionId: "fresh-session" })));
    const worktreeParent = "/configured parent/Project";
    target.context.helpers.machine.projects.getWorktreeFolder.mockResolvedValue({ path: worktreeParent, configured: true });
    await open(target);
    expect(target.context.helpers.machine.projects.getWorktreeFolder).toHaveBeenCalledExactlyOnceWith("project");
    expect(Array.from(control("#branches", HTMLDataListElement).options, (option) => option.value)).toEqual(["HEAD", ...prepared.branches]);
    const hint = control("#folder-hint", HTMLElement);
    expect(hint.hidden).toBe(false);
    expect(hint.textContent).toContain(worktreeParent);
    control("#description", HTMLTextAreaElement).value = "Fix login";
    submit();
    await vi.waitFor(() => { expect(control("#status", Element).textContent).toContain("Conversation started"); });
    expect(target.request.mock.calls[1]?.slice(0, 2)).toEqual(["dispatch", { base: "HEAD", description: "Fix login", worktreeParent }]);
  });

  it("creates from the name alone without dispatching or navigating, then re-lists the project", async () => {
    const parent = "/srv/team\\archive";
    const path = `${parent}/fix: build`;
    const target = setup(vi.fn((operation) => Promise.resolve(operation === "prepare" ? prepared : { path })));
    target.context.helpers.machine.projects.getWorktreeFolder.mockResolvedValue({ path: parent, configured: true });
    expect(target.manualAction.placement).toBe("workspace-create");
    target.manualAction.run(target.context);
    await vi.waitFor(() => { expect(control("#manual-fields", HTMLFieldSetElement).disabled).toBe(false); });
    expect(control("#agent-fields", HTMLElement).hidden).toBe(true);
    expect(control("#location-editor", HTMLElement).hidden).toBe(true);
    fill("#worktree-name", "../outside");
    submit();
    expect(control("#error", HTMLElement).hidden).toBe(false);
    expect(target.request).toHaveBeenCalledTimes(1);
    fill("#worktree-name", "fix: build");
    submit(); submit();
    await vi.waitFor(() => { expect(control("#status", Element).textContent).toContain(path); });
    expect(target.request.mock.calls.map((call) => call.slice(0, 2))).toEqual([
      ["prepare", null], ["create-worktree", { destination: path, branch: "fix-build", base: "HEAD" }],
    ]);
    expect(target.context.helpers.selection.refreshProjectWorkspaces).toHaveBeenCalledOnce();
    expect(target.context.helpers.navigate).not.toHaveBeenCalled();
    expect(target.context.helpers.prompt.insertText).not.toHaveBeenCalled();
  });

  it("retries the folder lookup without rerunning Git preparation or bypassing the configured parent", async () => {
    const target = setup();
    const parent = "/configured parent";
    target.context.helpers.machine.projects.getWorktreeFolder.mockRejectedValueOnce(new Error("Temporary lookup failure"))
      .mockResolvedValueOnce({ path: parent, configured: true });
    target.action.run(target.context);
    await vi.waitFor(() => { expect(control("#error", HTMLElement).textContent).toContain("Temporary lookup failure"); });
    expect(control("button[type=submit]", HTMLButtonElement).disabled).toBe(true);
    submit();
    expect(target.request).toHaveBeenCalledTimes(1);
    control("#retry-folder", HTMLButtonElement).click();
    await vi.waitFor(() => { expect(control("button[type=submit]", HTMLButtonElement).disabled).toBe(false); });
    control("#description", HTMLTextAreaElement).value = "Fix login";
    submit();
    await vi.waitFor(() => { expect(control("#status", HTMLElement).textContent).toContain("Conversation started"); });
    expect(target.request.mock.calls.map((call) => call.slice(0, 2))).toEqual([
      ["prepare", null], ["dispatch", { base: "HEAD", description: "Fix login", worktreeParent: parent }],
    ]);
  });

  it("retries opening a worktree that was not listed without creating it again", async () => {
    const path = "/repo-worktrees/task";
    const target = setup(vi.fn((operation) => Promise.resolve(operation === "prepare" ? prepared : { path })));
    target.manualAction.run(target.context);
    await vi.waitFor(() => { expect(control("#manual-fields", HTMLFieldSetElement).disabled).toBe(false); });
    fill("#worktree-name", "task");
    submit();
    const go = control("#go-to-result", HTMLButtonElement);
    await vi.waitFor(() => {
      expect(go.hidden).toBe(false);
      expect(go.disabled).toBe(false);
    });
    go.click();
    await vi.waitFor(() => { expect(control("#error", HTMLElement).hidden).toBe(false); });
    expect(target.context.helpers.navigate).not.toHaveBeenCalled();
    target.listWorkspaces.mockResolvedValue([{ id: "new-worktree", path, projectId: "project", label: "Task", isMain: false }]);
    go.click();
    await vi.waitFor(() => { expect(document.body.children).toHaveLength(0); });
    expect(target.context.helpers.navigate).toHaveBeenCalledExactlyOnceWith({ machineId: "remote", projectId: "project", workspaceId: "new-worktree" });
    expect(target.request).toHaveBeenCalledTimes(2);
  });

  it("refreshes Workspaces and prevents retry after confirmed creation with a Git warning", async () => {
    const path = "/repo-worktrees/task";
    const warning = "checkout setup failed";
    const target = setup(vi.fn((operation) => Promise.resolve(operation === "prepare" ? prepared : { path, warning })));
    target.manualAction.run(target.context);
    await vi.waitFor(() => { expect(control("#manual-fields", HTMLFieldSetElement).disabled).toBe(false); });
    fill("#worktree-name", "task");
    fill("#starting-point", "refs/remotes/origin/main");
    submit();
    await vi.waitFor(() => { expect(control("#cancel", HTMLButtonElement).disabled).toBe(false); });
    expect(target.request.mock.calls[1]?.slice(0, 2)).toEqual(["create-worktree", { destination: path, branch: "task", base: "refs/remotes/origin/main" }]);

    expect(control("#status", Element).textContent).toContain(path);
    const alert = control("#error", HTMLElement);
    expect(alert.hidden).toBe(false);
    expect(alert.textContent).toContain(warning);
    expect(target.context.helpers.selection.refreshProjectWorkspaces).toHaveBeenCalledOnce();
    expect(control("button[type=submit]", HTMLButtonElement).hidden).toBe(true);
    submit();
    expect(target.request).toHaveBeenCalledTimes(2);
  });

  it("allows fixing a rejected branch without losing entered fields when switching modes", async () => {
    const target = setup(vi.fn((operation) => operation === "prepare" ? Promise.resolve(prepared) : Promise.reject(new Error("branch already exists"))));
    target.manualAction.run(target.context);
    await vi.waitFor(() => { expect(control("#manual-fields", HTMLFieldSetElement).disabled).toBe(false); });
    fill("#worktree-name", "task");
    fill("#branch", "feature");
    submit();
    await vi.waitFor(() => { expect(control("#error", Element).textContent).toContain("branch already exists"); });
    expect(control("#manual-fields", HTMLElement).hidden).toBe(false);
    expect(target.context.helpers.selection.refreshProjectWorkspaces).not.toHaveBeenCalled();
    control("#agent-mode", HTMLButtonElement).click();
    expect(control("#manual-fields", HTMLElement).hidden).toBe(true);
    control("#manual-mode", HTMLButtonElement).click();
    expect(control("#branch", HTMLInputElement).value).toBe("feature");
    expect(control("#worktree-name", HTMLInputElement).value).toBe("task");
    expect(control("button[type=submit]", HTMLButtonElement).disabled).toBe(false);
  });

  it("cleans up and discards preparation results after disposal", async () => {
    let resolve: (value: JsonValue) => void = () => { throw new Error("Request not started"); };
    const target = setup(vi.fn(() => new Promise<JsonValue>((done) => { resolve = done; })));
    target.action.run(target.context);
    const options = target.request.mock.calls[0]?.[2];
    target.activation.dispose();
    expect(options?.signal?.aborted).toBe(true);
    resolve(prepared);
    await Promise.resolve();
    expect(document.body.children).toHaveLength(0);
    expect(target.context.helpers.navigate).not.toHaveBeenCalled();
  });

  it("closes on project/machine changes and unsubscribes on plugin shutdown", async () => {
    let changed: Parameters<PluginSelectionService["subscribe"]>[0] = () => undefined;
    const unsubscribe = vi.fn();
    const selection: PluginSelectionService = { getSnapshot: () => ({}), subscribe: (listener) => { changed = listener; return unsubscribe; } };
    const target = setup(undefined, selection);
    await open(target);
    await changed({ selectedMachine: { id: "other-machine", name: "Other", kind: "remote" } });
    expect(document.body.children).toHaveLength(0);
    expect(unsubscribe).toHaveBeenCalledOnce();
    await open(target);
    target.lifetime.abort();
    expect(document.body.children).toHaveLength(0);
    expect(unsubscribe).toHaveBeenCalledTimes(2);
  });
});

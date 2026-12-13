// @vitest-environment happy-dom

import { html, render, svg } from "lit";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FileIconsCapability, JsonValue, PluginCapability, PluginPeer, PluginRuntimeContext, Workspace, WorkspacePanelContext } from "@jmfederico/pi-web/plugin-api";
import { GIT_FILE_VIEW_STORAGE_KEY } from "./browser/gitFileViewPreference.js";
import plugin from "./browser/pi-web-plugin.js";
import { LocalizationService } from "../../src/client/src/localization/service.js";
import { createPluginLocalization } from "../../src/client/src/plugins/localization.js";

const projectId = "project-1";
const workspaceId = "workspace-1";
const releaseStyles = vi.fn();
const stylesheetIntegration = {
  registerRoot: vi.fn(() => releaseStyles),
  subscribe: vi.fn(),
  createController: vi.fn(),
};

const gitWorkspace: Workspace = {
  id: workspaceId,
  projectId,
  path: "/repo",
  label: "main",
  isMain: true,
  provider: { pluginId: "git", capabilities: { remove: false } },
};

afterEach(() => {
  vi.useRealTimers();
  window.localStorage.clear();
  window.history.replaceState({}, "", "/");
  document.body.replaceChildren();
  restoreDocumentVisibility();
});

describe("bundled Git browser plugin", () => {
  it.each(["list", "tree"])("uses live file icons in %s view without losing Git status or directory disclosures", async (view) => {
    window.localStorage.setItem(GIT_FILE_VIEW_STORAGE_KEY, view);
    let url: string | undefined = "https://icons.test/typescript.svg";
    const listeners = new Set<() => void>();
    const resolveIcon = vi.fn(() => url);
    const release = vi.fn();
    const icons: FileIconsCapability = {
      resolveIcon,
      subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); release(); }; },
    };
    const panel = requiredPanel(activate("git", "git", new LocalizationService(), new AbortController(), icons));
    const requestRender = vi.fn();
    const context = { ...panelContext(backendFixture().request), host: { requestRender } };
    const container = document.createElement("div");
    document.body.append(container);
    await panel.onInvalidate?.(context);
    render(panel.render(context), container);
    await settleBackend();
    render(panel.render(context), container);
    if (view === "tree") {
      button(container, "src").click();
      render(panel.render(context), container);
      expect(button(container, "src").getAttribute("aria-expanded")).toBe("true");
      expect(button(container, "src").querySelector("pi-web-git-file-icon")).toBeNull();
    }
    const row = button(container, view === "tree" ? "main.ts" : "src/main.ts");
    const icon = row.querySelector("pi-web-git-file-icon");
    expect(resolveIcon).toHaveBeenCalledWith("src/main.ts");
    expect(icon?.shadowRoot?.querySelector("img")?.src).toBe(url);
    expect(icon?.shadowRoot?.querySelector("img")?.alt).toBe("");
    expect(icon?.shadowRoot?.querySelector("img")?.hidden).toBe(true);
    expect(icon?.shadowRoot?.querySelector("img")?.crossOrigin).toBe("anonymous");
    icon?.shadowRoot?.querySelector("img")?.dispatchEvent(new Event("load"));
    expect(icon?.shadowRoot?.querySelector<HTMLElement>(".mask")?.style.maskImage).toBe(`url("${url}")`);
    expect(icon?.shadowRoot?.querySelector("svg")).toBeNull();
    expect(row.querySelector(".ui-file-leading")?.getAttribute("aria-hidden")).toBe("true");
    expect(row.dataset["gitState"]).toBe("modified");
    expect(row.querySelector(".git-status")?.textContent).toBe("M");
    const calls = requestRender.mock.calls.length;
    url = "https://icons.test/typescript-light.svg";
    for (const listener of listeners) listener();
    expect(requestRender).toHaveBeenCalledTimes(calls + 1);
    render(panel.render(context), container);
    expect(icon?.shadowRoot?.querySelector("img")?.src).toBe(url);
    expect(button(container, view === "tree" ? "main.ts" : "src/main.ts")).toBe(row);
    url = undefined;
    for (const listener of listeners) listener();
    render(panel.render(context), container);
    expect(icon?.shadowRoot?.querySelector("img")).toBeNull();
    expect(icon?.shadowRoot?.querySelector(".mask")).toBeNull();
    expect(icon?.shadowRoot?.querySelector("svg")).not.toBeNull();
    container.remove();
    expect(listeners.size).toBe(0);
    expect(release).toHaveBeenCalledOnce();
    document.body.append(container);
    expect(listeners.size).toBe(1);
    render(null, container);
    expect(listeners.size).toBe(0);
    expect(release).toHaveBeenCalledTimes(2);
  });

  it("falls back after an image failure and ignores errors from a replaced image", async () => {
    let url = "https://icons.test/typescript.svg";
    const icons = { resolveIcon: () => url, subscribe: () => () => undefined };
    const panel = requiredPanel(activate("git", "git", new LocalizationService(), new AbortController(), icons));
    const context = panelContext(backendFixture({ files: [changedFile("main.ts")] }).request);
    const container = document.createElement("div");
    document.body.append(container);
    await panel.onInvalidate?.(context);
    render(panel.render(context), container);
    const icon = button(container, "main.ts").querySelector("pi-web-git-file-icon");
    const image = icon?.shadowRoot?.querySelector("img");
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    image?.dispatchEvent(new Event("error"));
    expect(warning).toHaveBeenCalledExactlyOnceWith("Failed to load Git file icon", url);
    expect(icon?.shadowRoot?.querySelector("svg")).not.toBeNull();
    url = "https://icons.test/typescript-light.svg";
    render(panel.render(context), container);
    expect(icon?.shadowRoot?.querySelector("img")?.src).toBe(url);
    image?.dispatchEvent(new Event("error"));
    expect(icon?.shadowRoot?.querySelector("img")?.src).toBe(url);
    warning.mockRestore();
    render(null, container);
  });

  it("requires the host's file icons capability and rejects incompatible payloads", () => {
    const capability = plugin.requires.find(({ id }) => id === "file-icons");
    if (capability === undefined) throw new Error("Expected file icons requirement");
    const icons = { resolveIcon: () => undefined, subscribe: () => () => undefined };
    expect(capability.parse(icons)).toBe(icons);
    for (const value of [null, {}, { ...icons, resolveIcon: undefined }, { ...icons, subscribe: undefined }]) {
      expect(() => capability.parse(value)).toThrow("Invalid PI WEB file icons");
    }
  });

  it.each(["list", "tree"])("shows change types and staging hints in %s view", async (view) => {
    window.localStorage.setItem(GIT_FILE_VIEW_STORAGE_KEY, view);
    const panel = requiredPanel(activate("git"));
    const backend = backendFixture({ files: [
      changedFile("added.ts", { index: "added", workingTree: "unmodified" }),
      changedFile("modified.ts"),
      changedFile("deleted.ts", { workingTree: "deleted" }),
      changedFile("renamed.ts", { index: "renamed", workingTree: "modified" }),
      changedFile("untracked.ts", { workingTree: "untracked" }),
      changedFile("conflict.ts", { index: "conflicted", workingTree: "modified" }),
    ] });
    const context = panelContext(backend.request);
    const container = document.createElement("div");
    document.body.append(container);
    await panel.onInvalidate?.(context);
    render(panel.render(context), container);

    await settleBackend();
    render(panel.render(context), container);
    const added = button(container, "added.ts");
    expect(added.dataset["gitState"]).toBe("added");
    expect(added.querySelector(".git-status")?.getAttribute("aria-label")).toBe("Added");
    expect(added.querySelector(".git-status")?.textContent).toBe("A");
    expect(added.querySelector(".git-staging")?.textContent).toBe("Staged");
    expect(button(container, "modified.ts").querySelector(".git-staging")?.textContent).toBe("Unstaged");
    expect(button(container, "deleted.ts").dataset["gitState"]).toBe("deleted");
    const both = button(container, "renamed.ts").querySelector(".git-staging");
    expect(both?.textContent).toBe("Both");
    expect(both?.getAttribute("title")).toBe("Staged: Renamed · Unstaged: Modified");
    const untracked = button(container, "untracked.ts");
    expect(untracked.querySelector(".git-status")?.textContent).toBe("?");
    expect(untracked.querySelector(".git-staging")).toBeNull();
    const conflict = button(container, "conflict.ts");
    expect(conflict.dataset["gitState"]).toBe("conflicted");
    expect(conflict.querySelector(".git-status")?.textContent).toBe("Conflicted");
    expect(conflict.querySelector(".git-staging")).toBeNull();
    render(null, container);
  });

  it("updates live labels, cached diffs and regional numbers without refetching source", async () => {
    const service = new LocalizationService({ development: true });
    const panelContributions = activate("git", "remote.git", service);
    const panel = requiredPanel(panelContributions);
    const backend = backendFixture({ ahead: 1234, behind: 2 });
    const context = panelContext(backend.request);
    const container = document.createElement("div");
    document.body.append(container);
    await panel.onInvalidate?.(context);
    render(panel.render(context), container);
    button(container, "src/main.ts").click();
    await settleBackend();
    render(panel.render(context), container);
    const source = [...container.querySelectorAll(".git-content")].map((node) => node.textContent);
    expect(source.length).toBeGreaterThan(0);
    backend.request.mockClear();
    const requests = vi.spyOn(context.host, "requestRender").mockClear();

    await service.setPreferences({ language: "en-XA", formatLocale: "de-DE" });
    expect(requests).toHaveBeenCalled();
    render(panel.render(context), container);
    expect(panel.title).not.toBe("Git");
    expect(panelContributions.actions?.[0]?.title).not.toBe("Go to Git");
    expect(container.querySelector(".git-summary")?.textContent).toContain("1.234");
    expect(container.querySelector('[role="group"]')?.getAttribute("aria-label")).not.toBe("Changed files view");
    expect(container.querySelector(".ui-file-meta")?.getAttribute("title")).not.toBe("Modified");

    await service.setPreferences({ language: "ar-XB", formatLocale: "ar-EG" });
    render(panel.render(context), container);
    expect(container.querySelector(".git-diff-grid")?.getAttribute("dir")).toBe("ltr");
    expect(container.querySelector(".ui-file-label bdi")?.textContent).toBe("src/main.ts");
    expect([...container.querySelectorAll(".git-content")].map((node) => node.textContent)).toEqual(source);
    expect([...container.querySelectorAll(".git-line-number")].some((node) => node.textContent === new Intl.NumberFormat("ar-EG", { useGrouping: false }).format(1))).toBe(true);
    expect(backend.request).not.toHaveBeenCalled();

    const remove = service.registerCatalog({ id: "git-test", namespace: "plugin:git:panel", locale: "fr", load: () => Promise.resolve({
      git: "Dépôt", refresh: "Actualiser", goToGit: "Ouvrir le dépôt", diffState: "{staged, select, yes {Index} other {Travail}}{truncated, select, yes { (limité)} other {}}",
    }) });
    await service.setPreferences({ language: "fr", formatLocale: "en" });
    render(panel.render(context), container);
    expect(panel.title).toBe("Dépôt");
    expect(panelContributions.actions?.[0]?.title).toBe("Ouvrir le dépôt");
    expect(button(container, "Actualiser")).toBeDefined();
    expect(container.querySelector(".git-viewer-header small")?.textContent).toBe("Index");
    remove();
  });

  it("owns localization observers across disconnect, reconnect and activation replacement", async () => {
    const service = new LocalizationService({ development: true });
    const panel = requiredPanel(activate("git", "git", service));
    const context = panelContext(backendFixture().request);
    await panel.onInvalidate?.(context);
    const container = document.createElement("div");
    document.body.append(container);
    render(panel.render(context), container);
    const requests = vi.spyOn(context.host, "requestRender");
    requests.mockClear();
    await service.setPreferences({ language: "en-XA", formatLocale: "en" });
    expect(requests).toHaveBeenCalledTimes(1);
    container.remove();
    requests.mockClear();
    await service.setPreferences({ language: "ar-XB", formatLocale: "en" });
    expect(requests).not.toHaveBeenCalled();
    document.body.append(container);
    expect(requests).toHaveBeenCalledTimes(1);
    render(panel.render(context), container);

    const secondService = new LocalizationService({ development: true });
    const lifetime = new AbortController();
    const secondPanel = requiredPanel(activate("git", "git", secondService, lifetime));
    await secondPanel.onInvalidate?.(context);
    render(secondPanel.render(context), container);
    await settleBackend();
    requests.mockClear();
    await service.setPreferences({ language: "en", formatLocale: "en" });
    expect(requests).not.toHaveBeenCalled();
    await secondService.setPreferences({ language: "en-XA", formatLocale: "en" });
    expect(requests).toHaveBeenCalledTimes(1);
    lifetime.abort();
    requests.mockClear();
    await secondService.setPreferences({ language: "ar-XB", formatLocale: "en" });
    expect(requests).not.toHaveBeenCalled();
  });

  it("translates cached missing-backend errors after a language change", async () => {
    const service = new LocalizationService({ development: true });
    const panel = requiredPanel(activate("git", "git", service));
    const context = panelContext(undefined);
    await panel.onInvalidate?.(context);
    const container = document.createElement("div");
    render(panel.render(context), container);
    const english = container.querySelector('[role="alert"]')?.textContent;
    await service.setPreferences({ language: "en-XA", formatLocale: "en" });
    render(panel.render(context), container);
    expect(container.querySelector('[role="alert"]')?.textContent).not.toBe(english);
  });

  it("requires stylesheet integration v1 and rejects invalid payloads", () => {
    const capability = plugin.requires[0];
    if (capability === undefined) throw new Error("Expected stylesheet integration requirement");
    expect(capability).toMatchObject({ pluginId: "pi-web", id: "stylesheet-integration", version: 1 });
    expect(capability.parse(stylesheetIntegration)).toBe(stylesheetIntegration);
    for (const value of [null, {}, { ...stylesheetIntegration, registerRoot: 1 }, { ...stylesheetIntegration, subscribe: null }, { ...stylesheetIntegration, createController: null }]) {
      expect(() => capability.parse(value)).toThrow("Invalid PI WEB stylesheet integration");
    }
  });

  it("opts the containing panel root into shared UI for its mounted lifetime", () => {
    const panel = requiredPanel(activate("git"));
    const host = document.createElement("div");
    const root = host.attachShadow({ mode: "open" });
    document.body.append(host);
    stylesheetIntegration.registerRoot.mockClear();
    releaseStyles.mockClear();
    const context = panelContext(backendFixture().request);
    render(panel.render(context), root);
    render(panel.render(context), root);
    expect(stylesheetIntegration.registerRoot).toHaveBeenCalledExactlyOnceWith(root, { sharedUi: true });
    expect(root.querySelector("style[data-ui-styles]")).toBeNull();
    host.remove();
    expect(releaseStyles).toHaveBeenCalledTimes(1);
    document.body.append(host);
    expect(stylesheetIntegration.registerRoot).toHaveBeenCalledTimes(2);
    render(null, root);
    expect(releaseStyles).toHaveBeenCalledTimes(2);
  });

  it("contributes provider-owned actions and a panel that replacements suppress", async () => {
    const contributions = activate("git");
    const panel = contributions.workspacePanels?.[0];
    if (panel === undefined) throw new Error("Expected Git workspace panel");
    const backend = backendFixture();
    const context = panelContext(backend.request);

    expect(panel.id).toBe("workspace.git");
    expect(panel.order).toBe(20);
    expect(panel.icon).toBeDefined();
    expect(panel.visible?.(context)).toBe(true);
    expect(panel.visible?.(panelContext(backend.request, {
      ...gitWorkspace,
      // Legacy Git-shaped data must not override a declared replacement owner.
      provider: { pluginId: "jj", capabilities: { remove: false } },
    }))).toBe(false);

    const selectWorkspaceTool = vi.fn<PluginRuntimeContext["selectWorkspaceTool"]>();
    const refreshWorkspacePanels = vi.fn<PluginRuntimeContext["refreshWorkspacePanels"]>(() => panel.onInvalidate?.(context));
    const runtime = runtimeContext({ selectWorkspaceTool, refreshWorkspacePanels });
    const goToGit = contributions.actions?.find((action) => action.id === "view.git");
    const refresh = contributions.actions?.find((action) => action.id === "workspace.refresh-git");

    expect(contributions.actions?.map(({ id }) => id)).toEqual(["view.git", "workspace.refresh-git"]);
    expect(goToGit?.shortcut).toBeUndefined();
    expect(refresh?.shortcut).toBeUndefined();
    expect(goToGit?.shortcutAliases).toEqual(["core:view.git"]);
    expect(refresh?.shortcutAliases).toEqual(["core:workspace.refresh-git"]);
    expect(goToGit?.enabled?.(runtime)).toBe(true);
    await goToGit?.run(runtime);
    expect(selectWorkspaceTool).toHaveBeenCalledWith("git:workspace.git");

    await refresh?.run(runtime);
    expect(refreshWorkspacePanels).toHaveBeenCalledWith("git:workspace.git");
    expect(backend.request).toHaveBeenCalledWith("status", null);

    backend.request.mockClear();
    await panel.onInvalidate?.(context);
    expect(backend.request).toHaveBeenCalledWith("status", null);
  });

  it("inspects the repository from a folder workspace without requiring workspace ownership", async () => {
    const folder: Workspace = { id: workspaceId, projectId, path: "/repo/app", label: "app", isMain: true };
    const backend = backendFixture({ files: [changedFile("outside.txt")] });
    const panel = requiredPanel(activate("git"));
    const context = panelContext(backend.request, folder);
    expect(panel.visible?.(context)).toBe(true);
    await panel.onInvalidate?.(context);
    const container = document.createElement("div");
    document.body.append(container);
    render(panel.render(context), container);
    expect(backend.request).toHaveBeenCalledWith("status", null);
    expect(container.textContent).toContain("outside.txt");
  });

  it("uses source identity for ownership and runtime identity for federated routes", async () => {
    const runtimePluginId = "machine.72656d6f74652d31.git";
    const contributions = activate("git", runtimePluginId);
    const panel = requiredPanel(contributions);
    const backend = backendFixture();

    expect(panel.visible?.(panelContext(backend.request))).toBe(true);
    expect(panel.visible?.(panelContext(backend.request, {
      ...gitWorkspace,
      provider: { pluginId: runtimePluginId, capabilities: { remove: false } },
    }))).toBe(false);

    const selectWorkspaceTool = vi.fn<PluginRuntimeContext["selectWorkspaceTool"]>();
    const action = contributions.actions?.find((candidate) => candidate.id === "view.git");
    await action?.run(runtimeContext({ selectWorkspaceTool }));
    expect(selectWorkspaceTool).toHaveBeenCalledWith(`${runtimePluginId}:workspace.git`);
  });

  it("keeps visibility checks free of route side effects", () => {
    window.history.replaceState({}, "", `/?project=${projectId}&workspace=${workspaceId}&core.workspace.git--diff=README.md`);
    const replaceState = vi.spyOn(window.history, "replaceState");
    const panel = requiredPanel(activate("git"));

    expect(panel.visible?.(panelContext(backendFixture().request))).toBe(true);

    expect(replaceState).not.toHaveBeenCalled();
    expect(new URL(window.location.href).searchParams.get("core.workspace.git--diff")).toBe("README.md");
  });

  it("uses the generic panel invalidation hook and reports an actionable error without a paired backend", async () => {
    const panel = requiredPanel(activate("git"));
    const context = panelContext(undefined);
    expect(panel.visible?.(context)).toBe(true);

    await panel.onInvalidate?.(context);
    const container = document.createElement("div");
    render(panel.render(context), container);

    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "Git workspace backend is unavailable. Update and restart PI WEB on this machine, then reload the browser.",
    );
  });

  it("loads status and diffs through context.peer, preserves URL selection, views, grouping, and rich diff rendering", async () => {
    window.history.replaceState({}, "", `/?project=${projectId}&workspace=${workspaceId}`);
    const backend = backendFixture({
      files: [
        changedFile("src/main.ts"),
        changedFile("vendor/harl", { submoduleFromCommit: "abc1234", submoduleToCommit: "def5678" }),
        changedFile("vendor/harl/lib.ts"),
      ],
      submodules: ["vendor/harl"],
    });
    const panel = requiredPanel(activate("git"));
    const context = panelContext(backend.request);
    expect(panel.visible?.(context)).toBe(true);

    const container = document.createElement("div");
    document.body.append(container);
    render(panel.render(context), container);
    await settleBackend();
    render(panel.render(context), container);

    expect(container.textContent).toContain("main");
    expect(button(container, "src/main.ts")).toBeDefined();
    expect(button(container, "harl").textContent).toContain("submodule");

    button(container, "harl").click();
    render(panel.render(context), container);
    expect(button(container, "abc1234 → def5678")).toBeDefined();
    expect(button(container, "lib.ts")).toBeDefined();

    button(container, "src/main.ts").click();
    expect(new URL(window.location.href).searchParams.get("git.workspace.git--diff")).toBe("src/main.ts");
    await settleBackend();
    render(panel.render(context), container);

    expect(backend.request).toHaveBeenCalledWith("diff", { path: "src/main.ts" });
    expect(backend.request).toHaveBeenCalledWith("diff", { path: "src/main.ts", staged: true });
    expect(container.textContent).toContain("staged");
    expect(container.textContent).toContain("unstaged");
    const selectedRow = button(container, "src/main.ts");
    expect(selectedRow.classList.contains("selected")).toBe(true);
    expect(selectedRow.querySelector(".ui-file-label")?.textContent).toBe("src/main.ts");
    expect(selectedRow.querySelector(".ui-file-meta")?.textContent).toBe("M");
    expect(container.querySelector('[role="table"][aria-label="Unified diff"]')).not.toBeNull();
    expect([...container.querySelectorAll(".inline-change")].map((entry) => entry.textContent)).toContain("new");

    button(container, "Tree").click();
    render(panel.render(context), container);
    expect(window.localStorage.getItem(GIT_FILE_VIEW_STORAGE_KEY)).toBe("tree");
    expect(findButton(container, "src/main.ts")).toBeUndefined();
    button(container, "src").click();
    render(panel.render(context), container);
    expect(button(container, "main.ts")).toBeDefined();

    render(null, container);
  });

  it.each([false, true])("keeps unchanged background polls quiet (selected diff: %s)", async (selected) => {
    vi.useFakeTimers();
    const backend = backendFixture();
    const panel = requiredPanel(activate("git"));
    const requestRender = vi.fn();
    const context = { ...panelContext(backend.request), host: { requestRender } };
    const container = document.createElement("div");
    document.body.append(container);
    render(panel.render(context), container);
    render(panel.render(context), container);
    expect(button(container, "Refresh").disabled).toBe(true);
    await settleBackend();
    render(panel.render(context), container);
    if (selected) {
      button(container, "src/main.ts").click();
      await settleBackend();
      render(panel.render(context), container);
    }
    requestRender.mockClear();
    const respond = backend.request.getMockImplementation();
    if (respond === undefined) throw new Error("Expected backend implementation");
    let release: () => void = () => { throw new Error("Expected pending request"); };
    const pending = new Promise<void>((resolve) => { release = resolve; });
    backend.request.mockImplementation(async (operation, input) => {
      await pending;
      return respond(operation, input);
    });

    await vi.advanceTimersByTimeAsync(8_000);
    expect(requestRender).not.toHaveBeenCalled();
    render(panel.render(context), container);
    expect(button(container, "Refresh").disabled).toBe(false);
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(requestRender).not.toHaveBeenCalled();

    button(container, "Refresh").click();
    render(panel.render(context), container);
    expect(button(container, "Refresh").disabled).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    render(panel.render(context), container);
    expect(button(container, "Refresh").disabled).toBe(false);
    expect(requestRender).toHaveBeenCalled();
    render(null, container);
  });

  it("shows explicit refresh feedback when joining an in-flight background poll", async () => {
    vi.useFakeTimers();
    const backend = backendFixture();
    const panel = requiredPanel(activate("git"));
    const requestRender = vi.fn();
    const context = { ...panelContext(backend.request), host: { requestRender } };
    const container = document.createElement("div");
    document.body.append(container);
    render(panel.render(context), container);
    await settleBackend();
    render(panel.render(context), container);
    const respond = backend.request.getMockImplementation();
    if (respond === undefined) throw new Error("Expected backend implementation");
    let release: () => void = () => { throw new Error("Expected pending request"); };
    const pending = new Promise<void>((resolve) => { release = resolve; });
    backend.request.mockImplementation(async (operation, input) => {
      await pending;
      return respond(operation, input);
    });
    await vi.advanceTimersByTimeAsync(8_000);
    backend.request.mockClear();
    requestRender.mockClear();
    button(container, "Refresh").click();
    expect(backend.request).not.toHaveBeenCalled();
    expect(requestRender).toHaveBeenCalledOnce();
    render(panel.render(context), container);
    expect(button(container, "Refresh").disabled).toBe(true);
    requestRender.mockClear();
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(requestRender).toHaveBeenCalledOnce();
    render(panel.render(context), container);
    expect(button(container, "Refresh").disabled).toBe(false);
    render(null, container);
  });

  it.each(["status", "diff"])("renders background %s errors and recovery, but not repeated failures", async (operation) => {
    vi.useFakeTimers();
    const backend = backendFixture();
    const panel = requiredPanel(activate("git"));
    const container = document.createElement("div");
    const requestRender = vi.fn();
    const context = { ...panelContext(backend.request), host: { requestRender } };
    document.body.append(container);
    render(panel.render(context), container);
    await settleBackend();
    render(panel.render(context), container);
    button(container, "src/main.ts").click();
    await settleBackend();
    const respond = backend.request.getMockImplementation();
    if (respond === undefined) throw new Error("Expected backend implementation");
    backend.request.mockImplementation((requested, input) => requested === operation
      ? Promise.reject(new Error("Polling failed")) : respond(requested, input));
    requestRender.mockClear();
    await vi.advanceTimersByTimeAsync(8_000);
    expect(requestRender).toHaveBeenCalled();
    render(panel.render(context), container);
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("Could not refresh Git. Try refreshing again.");
    requestRender.mockClear();
    await vi.advanceTimersByTimeAsync(8_000);
    expect(requestRender).not.toHaveBeenCalled();

    backend.request.mockImplementation(respond);
    await vi.advanceTimersByTimeAsync(8_000);
    expect(requestRender).toHaveBeenCalled();
    render(panel.render(context), container);
    expect(container.querySelector('[role="alert"]')).toBeNull();
    render(null, container);
  });

  it("renders changed status, staged and unstaged diffs, and removed selection during polls", async () => {
    vi.useFakeTimers();
    const backend = backendFixture();
    const panel = requiredPanel(activate("git"));
    const container = document.createElement("div");
    const requestRender = vi.fn();
    const context = { ...panelContext(backend.request), host: { requestRender } };
    document.body.append(container);
    render(panel.render(context), container);
    await settleBackend();
    render(panel.render(context), container);
    button(container, "src/main.ts").click();
    await settleBackend();
    requestRender.mockClear();
    backend.status.files.push(changedFile("added.ts"));
    await vi.advanceTimersByTimeAsync(8_000);
    expect(requestRender).toHaveBeenCalled();
    render(panel.render(context), container);
    expect(button(container, "added.ts")).toBeDefined();

    const respond = backend.request.getMockImplementation();
    if (respond === undefined) throw new Error("Expected backend implementation");
    for (const staged of [true, false]) {
      backend.request.mockImplementation(async (operation, input) => {
        const response = await respond(operation, input);
        return operation === "diff" && isRecord(response) && response["staged"] === staged
          ? { ...response, hash: `changed-${String(staged)}`, diff: `@@ -1 +1 @@\n-old\n+changed-${String(staged)}` }
          : response;
      });
      requestRender.mockClear();
      await vi.advanceTimersByTimeAsync(8_000);
      expect(requestRender).toHaveBeenCalled();
      render(panel.render(context), container);
      expect(container.textContent).toContain(`changed-${String(staged)}`);
    }
    backend.status.files = [];
    requestRender.mockClear();
    await vi.advanceTimersByTimeAsync(8_000);
    expect(requestRender).toHaveBeenCalled();
    render(panel.render(context), container);
    expect(container.querySelector('[aria-label="Unified diff"]')).toBeNull();
    render(null, container);
  });

  it("refreshes truncation metadata even when polled diff text has the same hash", async () => {
    vi.useFakeTimers();
    const backend = backendFixture();
    const panel = requiredPanel(activate("git"));
    const requestRender = vi.fn();
    const context = { ...panelContext(backend.request), host: { requestRender } };
    const container = document.createElement("div");
    document.body.append(container);
    render(panel.render(context), container);
    await settleBackend();
    render(panel.render(context), container);
    button(container, "src/main.ts").click();
    await settleBackend();
    const respond = backend.request.getMockImplementation();
    if (respond === undefined) throw new Error("Expected backend implementation");
    backend.request.mockImplementation(async (operation, input) => {
      const response = await respond(operation, input);
      return operation === "diff" && isRecord(response) ? { ...response, truncated: true } : response;
    });
    requestRender.mockClear();
    await vi.advanceTimersByTimeAsync(8_000);
    expect(requestRender).toHaveBeenCalled();
    render(panel.render(context), container);
    expect(container.querySelector(".git-viewer-header")?.textContent).toContain("truncated");
    requestRender.mockClear();
    await vi.advanceTimersByTimeAsync(8_000);
    expect(requestRender).not.toHaveBeenCalled();
    render(null, container);
  });

  it("stops polling while the tab is hidden and catches up when it becomes visible", async () => {
    vi.useFakeTimers();
    const backend = backendFixture();
    const panel = requiredPanel(activate("git"));
    const context = panelContext(backend.request);
    const container = document.createElement("div");
    document.body.append(container);
    render(panel.render(context), container);
    await settleBackend();
    const statusCalls = () => backend.request.mock.calls.filter(([operation]) => operation === "status").length;
    const afterFirstRender = statusCalls();

    setDocumentVisibility("hidden");
    await vi.advanceTimersByTimeAsync(24_000);
    expect(statusCalls()).toBe(afterFirstRender);

    setDocumentVisibility("visible");
    await settleBackend();
    expect(statusCalls()).toBe(afterFirstRender + 1);
    await vi.advanceTimersByTimeAsync(8_000);
    expect(statusCalls()).toBe(afterFirstRender + 2);

    setDocumentVisibility("hidden");
    render(null, container);
  });

  it.each(["visible", "hidden", "detached", "switched"])("handles a visibility resume during an in-flight diff (panel then %s)", async (next) => {
    vi.useFakeTimers();
    const backend = backendFixture();
    const panel = requiredPanel(activate("git"));
    const context = panelContext(backend.request);
    const container = document.createElement("div");
    document.body.append(container);
    render(panel.render(context), container);
    await settleBackend();
    render(panel.render(context), container);
    button(container, "src/main.ts").click();
    await settleBackend();

    const respond = backend.request.getMockImplementation();
    if (respond === undefined) throw new Error("Expected backend implementation");
    let release: () => void = () => { throw new Error("Expected pending request"); };
    const pending = new Promise<void>((resolve) => { release = resolve; });
    backend.request.mockClear();
    backend.request.mockImplementationOnce(respond).mockImplementationOnce(async (operation, input) => {
      await pending;
      return respond(operation, input);
    });
    await vi.advanceTimersByTimeAsync(8_000);
    const operations = () => backend.request.mock.calls.map(([operation]) => operation);
    expect(operations()).toEqual(["status", "diff", "diff"]);

    setDocumentVisibility("hidden");
    backend.status.files.push(changedFile("added-while-hidden.ts"));
    setDocumentVisibility("visible");
    expect(operations()).toEqual(["status", "diff", "diff"]);
    if (next === "hidden") setDocumentVisibility("hidden");
    if (next === "detached") render(null, container);
    const other = next === "switched" ? backendFixture() : undefined;
    if (other !== undefined) {
      render(panel.render(panelContext(other.request, { ...gitWorkspace, id: "workspace-2" })), container);
      expect(other.request).toHaveBeenCalledWith("status", null);
    }

    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(operations().filter((operation) => operation === "status")).toHaveLength(next === "visible" ? 2 : 1);
    if (other !== undefined) expect(other.request).toHaveBeenCalledOnce();
    if (next === "visible") {
      render(panel.render(context), container);
      expect(findButton(container, "added-while-hidden.ts")).toBeDefined();
    }
    render(null, container);
  });

  it("preserves a deep link when entering a fresh workspace after route initialization", async () => {
    window.history.replaceState({}, "", `/?project=${projectId}&workspace=${workspaceId}`);
    const panel = requiredPanel(activate("git"));
    const firstBackend = backendFixture();
    const firstContext = panelContext(firstBackend.request);
    const container = document.createElement("div");
    document.body.append(container);
    render(panel.render(firstContext), container);
    await settleBackend();
    render(null, container);

    const secondWorkspace = { ...gitWorkspace, id: "workspace-2" };
    const secondBackend = backendFixture({ files: [changedFile("README.md")] });
    const secondContext = panelContext(secondBackend.request, secondWorkspace);
    window.history.replaceState({}, "", `/?project=${projectId}&workspace=${secondWorkspace.id}&core.workspace.git--diff=README.md`);
    render(panel.render(secondContext), container);
    await settleBackend();

    expect(secondBackend.request).toHaveBeenCalledWith("diff", { path: "README.md" });
    expect(new URL(window.location.href).searchParams.get("git.workspace.git--diff")).toBe("README.md");
    render(null, container);
  });

  it("scopes cached state by machine and evicts old workspaces", async () => {
    const panel = requiredPanel(activate("git"));
    const localBackend = backendFixture({ branch: "local-main" });
    const remoteBackend = backendFixture({ branch: "remote-main" });
    const localContext = panelContext(localBackend.request, gitWorkspace, "local");
    const remoteContext = panelContext(remoteBackend.request, gitWorkspace, "remote-1");

    await panel.onInvalidate?.(localContext);
    await panel.onInvalidate?.(remoteContext);
    const container = document.createElement("div");
    document.body.append(container);
    render(panel.render(localContext), container);
    expect(container.textContent).toContain("local-main");
    render(panel.render(remoteContext), container);
    expect(container.textContent).toContain("remote-main");

    const oldestBackend = backendFixture({ branch: "oldest" });
    const oldestContext = panelContext(oldestBackend.request, { ...gitWorkspace, id: "bounded-0" });
    await panel.onInvalidate?.(oldestContext);
    // Traverse well beyond the intentionally small workspace-state cache.
    for (let index = 1; index <= 16; index += 1) {
      const backend = backendFixture({ branch: `bounded-${String(index)}` });
      await panel.onInvalidate?.(panelContext(backend.request, { ...gitWorkspace, id: `bounded-${String(index)}` }));
    }

    render(panel.render(oldestContext), container);
    await settleBackend();
    expect(oldestBackend.request.mock.calls.filter(([operation]) => operation === "status")).toHaveLength(2);
    render(null, container);
  });

  it("restores deep-linked selections, clears removed files, and polls only while mounted", async () => {
    vi.useFakeTimers();
    window.history.replaceState({}, "", `/?project=${projectId}&workspace=${workspaceId}&core.workspace.git--diff=README.md`);
    const backend = backendFixture({ files: [changedFile("README.md")] });
    const panel = requiredPanel(activate("git"));
    const context = panelContext(backend.request);
    panel.visible?.(context);
    const container = document.createElement("div");
    document.body.append(container);
    render(panel.render(context), container);
    await settleBackend();
    render(panel.render(context), container);

    expect(backend.request).toHaveBeenCalledWith("diff", { path: "README.md" });
    expect(new URL(window.location.href).searchParams.get("git.workspace.git--diff")).toBe("README.md");
    expect(new URL(window.location.href).searchParams.has("core.workspace.git--diff")).toBe(false);

    const statusCallsBeforePoll = backend.request.mock.calls.filter(([operation]) => operation === "status").length;
    await vi.advanceTimersByTimeAsync(8_000);
    await settleBackend();
    expect(backend.request.mock.calls.filter(([operation]) => operation === "status")).toHaveLength(statusCallsBeforePoll + 1);

    backend.status.files = [];
    await vi.advanceTimersByTimeAsync(8_000);
    await settleBackend();
    expect(new URL(window.location.href).searchParams.has("git.workspace.git--diff")).toBe(false);

    render(null, container);
    const callsAfterDisconnect = backend.request.mock.calls.length;
    await vi.advanceTimersByTimeAsync(8_000);
    expect(backend.request).toHaveBeenCalledTimes(callsAfterDisconnect);
  });
});

function activate(pluginId: string, runtimePluginId = pluginId, service = new LocalizationService(), lifetime = new AbortController(), icons: FileIconsCapability = { resolveIcon: () => undefined, subscribe: () => () => undefined }) {
  const result = plugin.activate({
    apiVersion: 4,
    pluginId,
    runtimePluginId,
    localization: createPluginLocalization(service, pluginId, runtimePluginId, lifetime.signal),
    html,
    svg,
    signal: new AbortController().signal,
    lifetimeSignal: new AbortController().signal,
  });
  result.start({
    capabilities: { resolve: <Value,>(capability: PluginCapability<Value>): Value => capability.parse(capability.id === "file-icons" ? icons : stylesheetIntegration) },
    signal: new AbortController().signal,
  });
  return result.contributions;
}

function requiredPanel(contributions: ReturnType<typeof activate>) {
  const panel = contributions.workspacePanels?.[0];
  if (panel === undefined) throw new Error("Expected Git workspace panel");
  return panel;
}

function backendFixture(patch: { files?: ReturnType<typeof changedFile>[]; submodules?: string[]; branch?: string; ahead?: number; behind?: number } = {}) {
  const status = {
    isGitRepo: true,
    hash: `status-hash-${patch.branch ?? "main"}`,
    branch: patch.branch ?? "main",
    ahead: patch.ahead ?? 0,
    behind: patch.behind ?? 0,
    files: patch.files ?? [changedFile("src/main.ts")],
    submodules: patch.submodules ?? [],
  };
  const request = vi.fn((operation: string, input: JsonValue): Promise<JsonValue> => {
    if (operation === "status") return Promise.resolve({
      ...status,
      hash: `${status.hash}:${JSON.stringify(status.files)}`,
      files: [...status.files],
      submodules: [...status.submodules],
    });
    const staged = isRecord(input) && input["staged"] === true;
    const path = isRecord(input) && typeof input["path"] === "string" ? input["path"] : "diff";
    return Promise.resolve({
      path,
      staged,
      hash: staged ? "staged-hash" : "unstaged-hash",
      diff: staged ? "@@ -1 +1 @@\n-old value\n+new value" : "@@ -1 +1 @@\n-old work\n+new work",
      truncated: false,
    });
  });
  return { request, status };
}

function changedFile(path: string, patch: Record<string, JsonValue> = {}) {
  return { path, index: "unmodified", workingTree: "modified", ...patch };
}

function panelContext(request: NonNullable<PluginPeer["request"]> | undefined, workspace = gitWorkspace, machineId = "local"): WorkspacePanelContext {
  const noop = () => undefined;
  return {
    navigate: () => Promise.resolve(),
    machine: { id: machineId, name: machineId, kind: machineId === "local" ? "local" : "remote" },
    workspace,
    state: { selectedWorkspace: workspace, workspaceTool: "git:workspace.git", mainView: "workspace" },
    files: {
      readFile: () => Promise.reject(new Error("not implemented")),
      listFiles: () => Promise.reject(new Error("not implemented")),
      writeFile: () => Promise.reject(new Error("not implemented")),
      deleteFile: () => Promise.reject(new Error("not implemented")),
      moveFile: () => Promise.reject(new Error("not implemented")),
    },
    ...(request === undefined ? {} : { peer: { request } }),
    host: { requestRender: noop },
    prompt: { insertText: noop, getText: () => "", getSelection: () => null },
    terminal: { open: noop, runCommand: () => Promise.reject(new Error("not implemented")) },
  };
}

function runtimeContext(patch: Partial<PluginRuntimeContext> = {}): PluginRuntimeContext {
  const noop = () => undefined;
  return {
    navigate: () => Promise.resolve(),
    state: { selectedWorkspace: gitWorkspace, workspaceTool: "git:workspace.git", mainView: "workspace" },
    prompt: { insertText: noop, getText: () => "", getSelection: () => null },
    openActionPalette: noop,
    focusPrompt: noop,
    addProject: noop,
    configureAuth: noop,
    logoutAuth: noop,
    openThemePicker: noop,
    selectMainView: noop,
    selectWorkspaceTool: noop,
    openTerminal: noop,
    // oxlint-disable-next-line typescript/no-deprecated -- Fakes implement the full host action contract, including the deprecated alias.
    refreshFiles: noop,
    refreshWorkspacePanels: noop,
    refreshAppData: noop,
    reloadPage: noop,
    startSession: noop,
    archiveSession: noop,
    stopActiveWork: noop,
    ...patch,
  };
}

function button(container: ParentNode, text: string): HTMLButtonElement {
  const found = findButton(container, text);
  if (found === undefined) throw new Error(`Expected button ${text}; rendered text: ${container.textContent ?? ""}`);
  return found;
}

function findButton(container: ParentNode, text: string): HTMLButtonElement | undefined {
  return [...container.querySelectorAll("button")].find((candidate) => candidate.textContent.trim().includes(text));
}

async function settleBackend(): Promise<void> {
  for (let index = 0; index < 10; index += 1) await Promise.resolve();
}

function isRecord(value: JsonValue): value is Readonly<Record<string, JsonValue>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** happy-dom exposes a read-only visibility state; tests drive it directly. */
const originalVisibilityDescriptor = Object.getOwnPropertyDescriptor(Document.prototype, "visibilityState");

function setDocumentVisibility(visibility: "hidden" | "visible"): void {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => visibility });
  document.dispatchEvent(new Event("visibilitychange"));
}

function restoreDocumentVisibility(): void {
  // The override is an own property on the document instance; removing it
  // exposes the inherited getter again.
  Reflect.deleteProperty(document, "visibilityState");
  if (originalVisibilityDescriptor !== undefined) {
    Object.defineProperty(Document.prototype, "visibilityState", originalVisibilityDescriptor);
  }
}

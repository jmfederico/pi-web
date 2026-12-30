// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import relayPlugin from "../../../../pi-packages/relays/pi-web-plugin";
import { FilesRuntime } from "../../../../pi-web-plugins/files/FilesRuntime";
import standardSidebar from "../../../../pi-web-plugins/standard-sidebar/pi-web-plugin";
import { TerminalBrowserRuntime } from "../../../../pi-web-plugins/terminal/TerminalBrowserRuntime";
import type { TerminalContext } from "../../../../pi-web-plugins/terminal/TerminalContext";
import { TERMINAL_BROWSER_FACADE_CAPABILITY, TerminalFacade, type RequiredTerminalBrowserFacadeV1, type RequiredTerminalWorkspaceBindingV1 } from "../../../../pi-web-plugins/terminal/TerminalFacade";
import { InMemoryTerminalSelectionMemory } from "../../../../pi-web-plugins/terminal/terminalSelection";
import type { PiWebPluginV6, PluginCallbackHelpers, QualifiedContributionId, WorkspaceFilesCapabilityV1, WorkspacePanelContext as PublicWorkspacePanelContext } from "../../../plugin-api";
import type { Machine, Project, SessionInfo, TerminalCommandRun, Workspace, WorkspaceProviderResolution } from "../api";
import { machineScopedBundledPluginId, machineScopedPluginId } from "../../../shared/machinePluginIds";
import { initialAppState, type AppState } from "../appState";
import { localization } from "../localization/browser";
import { pluginRecoveryMessages as recovery } from "../pluginRecoveryMessages";
import { AppShellController } from "../appShell/appShellController";
import { loadCachedNewSessions, markCachedNewSessionInfo, rememberCachedNewSession } from "../cachedNewSessions";
import { loadDraft, saveDraft } from "../promptDraftStorage";
import { clearStagedAttachments, loadStagedAttachments, saveStagedAttachments, type PendingAttachment } from "../promptAttachmentStaging";
import { api as defaultApi, workspacesApi } from "../api";
import { navigationOrderPort } from "../api/navigationOrder";
import { machineSessionKey } from "../machineKeys";
import { browserErrorScopeKey, machineBrowserErrorScope, workspaceBrowserErrorScope } from "../browserErrors";
import type { MachineNavigationSnapshot } from "../controllers/machineNavigationMemory";
import type { NavigationFreshness, NavigationScope } from "../controllers/types";
import { SessionController, type SessionEventSocket } from "../controllers/sessionController";
import { WorkspaceController } from "../controllers/workspaceController";
import { SessionSocket, type SessionUiEvent } from "../sessionSocket";
import { loadExternalPlugins, type PluginManifestEntry } from "../plugins/external";
import { PluginRegistry } from "../plugins/registry";
import { adaptPublicPlugin } from "../plugins/publicContext";
import type { PiWebPlugin, PiWebPluginRegistration, PiWebPluginRegistrationDeclaration, PluginCapability, PluginRuntimeContext, SessionLabelContext, WorkspaceInvalidation, WorkspacePanelContext, WorkspacePanelNavigationV1 } from "../plugins/types";
import { PiWebApp } from "./PiWebApp";
import { html, LitElement, render } from "lit";
import { WorkspacePanel } from "./WorkspacePanel";

async function expectWorkspaceContentError(app: PiWebApp, message: string): Promise<void> {
  const host = document.createElement("div");
  document.body.append(host);
  render(callAppMethod(app, "renderWorkspacePanel"), host);
  const panel = host.querySelector("workspace-panel");
  if (!(panel instanceof WorkspacePanel)) throw new Error("Workspace panel was not rendered");
  await panel.updateComplete;
  expect(panel.shadowRoot?.textContent).toContain(message);
  expect(panel.shadowRoot?.querySelector(".panel-content")).toBeNull();
  expect(panel.shadowRoot?.querySelector("terminal-panel")).toBeNull();
  render(null, host);
  host.remove();
}

vi.mock("../plugins/external", () => ({ loadExternalPlugins: vi.fn() }));

const project: Project = { id: "project-1", name: "Project", path: "/repo", createdAt: "now" };
const remoteMachine: Machine = { id: "remote-1", name: "Remote", kind: "remote", createdAt: "now", updatedAt: "now" };
const TERMINAL_PANEL_ID = "pi-web.terminal:workspace.terminal";
const testApps = new Set<PiWebApp>();

const workspace: Workspace = {
  id: "workspace-1",
  projectId: "project-1",
  path: "/repo",
  label: "main",
  isMain: true,
  effectiveConfig: {},
};

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.mocked(loadExternalPlugins).mockReset();
});

afterEach(async () => {
  try {
    await disposeTestApps();
  } finally {
    testApps.clear();
    document.body.replaceChildren();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    window.localStorage.clear();
    window.sessionStorage.clear();
    await localization.setPreferences({ language: "en", formatLocale: "en" });
  }
});

describe("PiWebApp plugin host", () => {
  it("retains live required-plugin recovery and dismissal across language changes", async () => {
    installBrowserWindow("http://localhost/app");
    const app = createDetachedApp();
    stubPluginLoadRendering(app);
    const diagnostic = "raw /srv/插件: unavailable";
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await callAsyncAppMethod(app, "registerExternalPlugins", () => recovery.t("remoteSource", { name: "机器" }),
      () => Promise.reject(new Error(diagnostic)));
    const english = displayedError(app);
    for (const language of ["en-XA", "ar-XB"]) {
      await localization.setPreferences({ language, formatLocale: "en" });
      expect(displayedError(app)).toBe(recovery.t("loadFailed", {
        source: recovery.t("remoteSource", { name: "机器" }), detail: diagnostic,
      }));
      expect(displayedError(app)).not.toBe(english);
      expect(displayedError(app)).toContain(diagnostic);
    }
    callAppMethod(app, "dismissDisplayedError");
    await localization.setPreferences({ language: "en", formatLocale: "en" });
    expect(displayedError(app)).toBe("");
    await callAsyncAppMethod(app, "registerExternalPlugins", "PI WEB plugins", () => Promise.resolve({
      terminalMode: "required", declarations: [], registrations: [],
      failures: [{ entry: manifestEntry("pi-web.terminal"), error: new Error(diagnostic) }],
    }));
    expect(displayedError(app)).toBe(recovery.t("terminalLoadFailed", { detail: diagnostic }));
    for (const language of ["en-XA", "ar-XB"]) {
      await localization.setPreferences({ language, formatLocale: "en" });
      expect(displayedError(app)).toBe(recovery.t("terminalLoadFailed", { detail: diagnostic }));
    }
  });

  it("localizes nested browser activation guidance instead of freezing it", async () => {
    installBrowserWindow("http://localhost/app");
    const app = createDetachedApp();
    stubPluginLoadRendering(app);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await callAsyncAppMethod(app, "registerExternalPlugins", "PI WEB plugins", () => Promise.resolve({
      terminalMode: "required", declarations: [], registrations: [], failures: [],
    }));
    for (const language of ["en", "en-XA", "ar-XB"]) {
      await localization.setPreferences({ language, formatLocale: "en" });
      expect(displayedError(app)).toBe(recovery.t("terminalActivationFailed", {
        phase: "validate", detail: recovery.t("registrationMissing"),
      }));
    }
  });

  it("updates every empty session guidance state in both pseudo modes", async () => {
    installBrowserWindow("http://localhost/app");
    const app = createDetachedApp();
    const states = [
      { isLoadingProjects: true },
      { selectedProject: project, selectedWorkspace: workspace },
      { selectedProject: project },
      {},
      { projects: [project] },
    ];
    const english = ["Loading projects…", "Select or start a session.", "Select a workspace to start a session.", "Add a project to start a session.", "Select a project and workspace to start a session."];
    for (const [index, state] of states.entries()) {
      setAppState(app, { ...initialAppState(), ...state });
      await localization.setPreferences({ language: "en", formatLocale: "ar" });
      expect(callAppMethod(app, "sessionEmptyMessage")).toBe(english[index]);
      for (const language of ["en-XA", "ar-XB"]) {
        await localization.setPreferences({ language, formatLocale: "en" });
        expect(callAppMethod(app, "sessionEmptyMessage")).not.toBe(english[index]);
      }
    }
  });

  it("focuses the navigation trigger when there are no workspace panels", async () => {
    const panel = new WorkspacePanel();
    panel.onShowNavigation = vi.fn();
    document.body.append(panel);
    await panel.updateComplete;
    panel.focusTab();
    expect(panel.shadowRoot?.activeElement?.matches("[data-navigation-trigger]")).toBe(true);
  });

  it.each(["", "Requested plugin failed to load"])("keeps tool tabs usable without substituting content when a selected tool fails: %s", async (error) => {
    const app = createApp();
    setAppState(app, { ...initialAppState(), selectedProject: project, selectedWorkspace: workspace });
    const substitute = vi.fn(() => html`<p>Wrong panel</p>`);
    const panel = new WorkspacePanel();
    panel.workspace = workspace;
    panel.panels = [{ id: "test:other", title: "Other", render: substitute }];
    panel.tool = "missing:panel";
    panel.error = error;
    const select = vi.fn((tool: typeof panel.tool) => {
      panel.tool = tool;
      panel.error = "";
    });
    panel.onSelectTool = select;
    document.body.append(panel);
    await panel.updateComplete;
    expect(panel.shadowRoot?.textContent).toContain(error || "Workspace panel unavailable: missing:panel");
    expect(substitute).not.toHaveBeenCalled();
    const tab = panel.shadowRoot?.querySelector("button");
    expect(tab?.textContent).toContain("Other");
    tab?.click();
    await panel.updateComplete;
    expect(select).toHaveBeenCalledWith("test:other");
    expect(panel.shadowRoot?.querySelector(".panel-content")?.textContent).toContain("Wrong panel");
  });

  it.each(["tool=missing", "tool=missing&view=missing", "tool=missing%3Apanel"])("leaves no tab selected for an unavailable route and allows explicit recovery: %s", async (query) => {
    const browser = installBrowserWindow(`http://localhost/app?project=project-1&workspace=workspace-1&${query}`);
    const originalUrl = browser.url.href;
    const app = createDetachedApp();
    await markPluginLoadingReady(app);
    await appPluginRegistry(app).register({ id: "files", plugin: pluginWithPanel("Files", vi.fn()) });
    setAppState(app, {
      ...initialAppState(),
      selectedProject: project,
      selectedWorkspace: workspace,
      workspaces: [workspace],
      workspaceTool: "files:workspace.panel",
      mainView: "chat",
    });
    const host = document.createElement("div");
    document.body.append(host);
    await callAsyncAppMethod(app, "restoreRoute", false);
    render(app.render(), host);
    const panel = host.querySelector("workspace-panel");
    if (!(panel instanceof WorkspacePanel)) throw new Error("Workspace panel was not rendered");
    await panel.updateComplete;
    expect(panel.shadowRoot?.textContent).toContain("Workspace panel unavailable: missing");
    // Unavailable tools explain themselves inside the panel, not in a duplicate shell warning.
    expect(host.textContent).not.toContain("Workspace panel unavailable");
    if (query.includes("view=missing")) {
      expect(host.querySelector('.error.warning[role="alert"]')?.textContent).toContain("Unknown view: missing");
      for (const language of ["en-XA", "ar-XB"]) {
        await localization.setPreferences({ language, formatLocale: "en" });
        render(app.render(), host);
        const warning = host.querySelector('.error.warning[role="alert"]')?.textContent;
        expect(warning).not.toContain("Unknown view: missing");
        expect(warning).toContain("missing");
      }
      await localization.setPreferences({ language: "en", formatLocale: "en" });
      render(app.render(), host);
    } else {
      expect(host.querySelector('.error.warning[role="alert"]')).toBeNull();
    }
    expect(appState(app).browserErrors).toEqual({});
    expect(panel.shadowRoot?.querySelector(".panel-content")).toBeNull();
    expect(panel.shadowRoot?.querySelector(".selected, [aria-pressed=true]")).toBeNull();
    expect(browser.url.href).toBe(originalUrl);
    expect(browser.pushed).toEqual([]);
    expect(browser.replaced).toEqual([]);

    const files = panel.shadowRoot?.querySelector<HTMLButtonElement>('button[aria-label="Files"]');
    expect(files).not.toBeNull();
    expect(files?.disabled).toBe(false);
    files?.click();
    render(app.render(), host);
    await panel.updateComplete;
    expect(host.textContent).not.toContain("Workspace panel unavailable");
    expect(appState(app).browserErrors).toEqual({});
    expect(panel.shadowRoot?.textContent).not.toContain("Workspace panel unavailable");
    expect(panel.shadowRoot?.querySelector(".panel-content")?.textContent).toContain("Files");
    expect(files?.getAttribute("aria-pressed")).toBe("true");
    expect(files?.classList.contains("selected")).toBe(true);
    expect(browser.url.searchParams.get("tool")).toBe("files:workspace.panel");
    expect(browser.url.searchParams.get("view")).toBe("workspace");
    render(null, host);
    host.remove();
  });

  it.each([1440, 1180, 761, 760, 390])("separates an unknown view from a valid tool at width %i", async (width) => {
    const browser = installBrowserWindow("http://localhost/app?project=project-1&workspace=workspace-1&tool=files%3Aworkspace.panel&view=schat");
    const originalUrl = browser.url.href;
    const app = createDetachedApp();
    const shell: unknown = Reflect.get(app, "appShell");
    if (!(shell instanceof AppShellController)) throw new Error("App shell unavailable");
    shell.isMobileNavigationLayout = width <= 760;
    shell.isDesktopSideBySideLayout = width > 1180;
    await markPluginLoadingReady(app);
    await appPluginRegistry(app).register({ id: "files", plugin: pluginWithPanel("Files", vi.fn()) });
    setAppState(app, {
      ...initialAppState(), selectedProject: project, selectedWorkspace: workspace,
      workspaces: [workspace], workspaceTool: TERMINAL_PANEL_ID, mainView: "workspace",
    });
    await callAsyncAppMethod(app, "restoreRouteFor", {
      projectId: project.id, workspaceId: workspace.id, tool: "files:workspace.panel", view: "schat",
    }, true, { contributionQuery: {} });
    expect(callAppMethod(app, "effectiveMainView")).toBe(width <= 760 ? "navigation" : "workspace");
    expect(appState(app).workspaceTool).toBe("files:workspace.panel");
    expect(callAppMethod(app, "visibleBrowserErrorsForCurrentRoute", appState(app))).toEqual([]);
    const host = document.createElement("div");
    document.body.append(host);
    // Render without connecting the app, avoiding startup network effects.
    render(app.render(), host);
    const panel = host.querySelector("workspace-panel");
    if (!(panel instanceof WorkspacePanel)) throw new Error("Workspace panel was not rendered");
    await panel.updateComplete;
    const warning = host.querySelector('.error.warning[role="alert"]');
    expect(warning?.querySelector('.error-text')?.textContent).toBe("Unknown view: schat");
    expect(warning?.querySelector("button")).toBeNull();
    expect(appState(app).browserErrors).toEqual({});
    expect(host.querySelector(".shell")?.classList.contains(width <= 760 ? "navigation-view" : "workspace-view")).toBe(true);
    const toolTabs = panel.hideToolTabs ? host.querySelector("app-mobile-main-tabs") : panel;
    if (!(toolTabs instanceof LitElement)) throw new Error("Tool tabs were not rendered");
    await toolTabs.updateComplete;
    expect(toolTabs.shadowRoot?.querySelector('button[aria-label="Files"]')?.getAttribute("aria-pressed")).toBe(String(width > 760));
    expect(panel.shadowRoot?.querySelector(".panel-content")?.textContent).toContain("Files");
    expect(panel.error).toBe("");
    expect(browser.url.href).toBe(originalUrl);
    expect(browser.pushed).toEqual([]);
    expect(browser.replaced).toEqual([]);

    callAppMethod(app, "selectMainView", "chat");
    render(app.render(), host);
    expect(host.querySelector('.error.warning')).toBeNull();
    expect(host.textContent).not.toContain("Unknown view:");
    expect(appState(app).browserErrors).toEqual({});
    render(null, host);
  });

  describe.each([false, true])("independent route view and tool (mobile: %s)", (mobile) => {
    it.each([
      { view: "files:workspace.panel", tool: undefined, selected: false },
      { view: "core:workspace.files", tool: undefined, selected: false },
      { view: "files:workspace.panel", tool: "missing:panel", selected: false },
      { view: "core:workspace.terminal", tool: "files:workspace.panel", selected: true },
      { view: "navigation", tool: "missing:panel", selected: false },
      { view: "chat", tool: "missing:panel", selected: false },
      { view: "workspace", tool: "missing:panel", selected: false },
      { view: "navigation", tool: "files:workspace.panel", selected: true },
      { view: "chat", tool: "files:workspace.panel", selected: true },
    ])("retains view=$view and tool=$tool without translating either axis", async ({ view, tool, selected }) => {
      const params = new URLSearchParams({ project: project.id, workspace: workspace.id, view, "files.workspace.panel--file": "keep.ts" });
      if (tool !== undefined) params.set("tool", tool);
      const browser = installBrowserWindow(`http://localhost/app?${params}#anchor`);
      const originalUrl = browser.url.href;
      const app = createDetachedApp();
      const shell: unknown = Reflect.get(app, "appShell");
      if (!(shell instanceof AppShellController)) throw new Error("App shell unavailable");
      shell.isMobileNavigationLayout = mobile;
      shell.isDesktopSideBySideLayout = !mobile;
      await markPluginLoadingReady(app);
      await appPluginRegistry(app).register({ id: "files", plugin: pluginWithPanel("Files", vi.fn()) });
      setAppState(app, {
        ...initialAppState(), selectedProject: project, selectedWorkspace: workspace,
        workspaces: [workspace], workspaceTool: "files:workspace.panel", mainView: "workspace",
      });
      await callAsyncAppMethod(app, "restoreRoute", false);
      const host = document.createElement("div");
      document.body.append(host);
      render(app.render(), host);
      const panel = host.querySelector("workspace-panel");
      if (!(panel instanceof WorkspacePanel)) throw new Error("Workspace panel was not rendered");
      await panel.updateComplete;
      const validView = ["navigation", "chat", "workspace"].includes(view);
      const expectedView = validView ? view : mobile ? "navigation" : selected ? "workspace" : "chat";
      expect(appState(app).mainView).toBe(expectedView);
      expect(callAppMethod(app, "effectiveMainView")).toBe(expectedView);
      expect(host.querySelector(".shell")?.classList.contains(`${expectedView}-view`)).toBe(true);
      if (validView) expect(host.textContent).not.toContain("Unknown view:");
      else expect(host.querySelector('.error.warning[role="alert"]')?.textContent).toContain(`Unknown view: ${view}`);
      const toolTabs = mobile ? host.querySelector("app-mobile-main-tabs") : panel;
      if (!(toolTabs instanceof LitElement)) throw new Error("Tool tabs were not rendered");
      await toolTabs.updateComplete;
      expect(toolTabs.shadowRoot?.querySelector('button[aria-label="Files"]')?.getAttribute("aria-pressed")).toBe(String(selected && (!mobile || expectedView === "workspace")));
      if (selected) {
        expect(appState(app).workspaceTool).toBe("files:workspace.panel");
        expect(panel.shadowRoot?.querySelector(".panel-content")?.textContent).toContain("Files");
      } else if (tool === undefined) {
        // Omission uses the default tool; the invalid view must not select Files.
        expect(appState(app).workspaceTool).toBe(TERMINAL_PANEL_ID);
        expect(toolTabs.shadowRoot?.querySelector('button[aria-label="Terminal"]')?.getAttribute("aria-pressed")).toBe(String(!mobile || expectedView === "workspace"));
        expect(panel.shadowRoot?.querySelector(".panel-content")).not.toBeNull();
      } else {
        expect(panel.shadowRoot?.querySelector(".selected, [aria-pressed=true]")).toBeNull();
        expect(panel.shadowRoot?.querySelector(".panel-content")).toBeNull();
        expect(panel.shadowRoot?.textContent).toContain(`Workspace panel unavailable: ${tool}`);
      }
      expect(browser.url.href).toBe(originalUrl);
      expect(browser.pushed).toEqual([]);
      expect(browser.replaced).toEqual([]);
      render(null, host);
    });
  });

  it("restores the requested tool when its plugin becomes available without replacing the URL", async () => {
    const browser = installBrowserWindow("http://localhost/app?project=project-1&workspace=workspace-1&view=workspace&tool=files%3Aworkspace.panel");
    const originalUrl = browser.url.href;
    const app = createDetachedApp();
    await markPluginLoadingReady(app);
    setAppState(app, {
      ...initialAppState(), selectedProject: project, selectedWorkspace: workspace,
      workspaces: [workspace], workspaceTool: TERMINAL_PANEL_ID,
    });
    await callAsyncAppMethod(app, "restoreRoute", false);
    await expectWorkspaceContentError(app, "Workspace panel unavailable: files:workspace.panel");

    await appPluginRegistry(app).register({
      id: "files",
      plugin: {
        apiVersion: 4,
        name: "Recovering Files",
        activate: () => ({ contributions: { workspacePanels: [{
          id: "workspace.panel", title: "Files",
          render: () => html`<p>Recovered Files</p>`,
        }] } }),
      },
    });
    callAppMethod(app, "reconcileWorkspacePanelSelection");
    const host = document.createElement("div");
    document.body.append(host);
    render(app.render(), host);
    const panel = host.querySelector("workspace-panel");
    if (!(panel instanceof WorkspacePanel)) throw new Error("Workspace panel was not rendered");
    await panel.updateComplete;
    expect(panel.shadowRoot?.querySelector('button[aria-label="Files"]')?.getAttribute("aria-pressed")).toBe("true");
    expect(panel.shadowRoot?.querySelector(".panel-content")?.textContent).toContain("Recovered Files");
    expect(host.querySelector('.error.warning')).toBeNull();
    expect(browser.url.href).toBe(originalUrl);
    expect(browser.pushed).toEqual([]);
    expect(browser.replaced).toEqual([]);
    render(null, host);
  });

  it.each(["files", "core:workspace.files", "core:workspace.terminal"])("keeps removed legacy tool %s unavailable even when current plugins are loaded", async (tool) => {
    const browser = installBrowserWindow(`http://localhost/app?project=project-1&workspace=workspace-1&view=workspace&tool=${encodeURIComponent(tool)}&core.workspace.files--file=old.ts`);
    const originalUrl = browser.url.href;
    const app = createDetachedApp();
    await markPluginLoadingReady(app);
    await installTestTerminalComposition(app, "local");
    setAppState(app, {
      ...initialAppState(), selectedProject: project, selectedWorkspace: workspace,
      workspaces: [workspace], workspaceTool: TERMINAL_PANEL_ID,
    });
    const readFile = vi.fn<WorkspaceFilesCapabilityV1["readFile"]>(() => Promise.reject(new Error("Legacy query must not open a file")));
    await registerFilesRuntimePanel(app, new FilesRuntime(), testWorkspaceFiles({ readFile }), []);

    await callAsyncAppMethod(app, "restoreRoute", false);
    callAppMethod(app, "reconcileWorkspacePanelSelection");

    await expectWorkspaceContentError(app, `Workspace panel unavailable: ${tool}`);
    expect(readFile).not.toHaveBeenCalled();
    expect(browser.url.href).toBe(originalUrl);
    expect(browser.pushed).toEqual([]);
    expect(browser.replaced).toEqual([]);
  });

  it("commits a workspace view destination before applying the rendered selection", async () => {
    installBrowserWindow("http://localhost/app?project=project-1&workspace=workspace-1&tool=pi-web.terminal%3Aworkspace.terminal&view=chat");
    const app = createDetachedApp();
    await installTestTerminalComposition(app, "local");
    setAppState(app, {
      ...initialAppState(),
      selectedProject: project,
      selectedWorkspace: workspace,
      workspaces: [workspace],
      workspaceTool: TERMINAL_PANEL_ID,
      mainView: "chat",
    });

    let mainViewAtCommit: ReturnType<typeof initialAppState>["mainView"] | undefined;
    vi.spyOn(window.history, "pushState").mockImplementation((state, title, next) => {
      mainViewAtCommit = appState(app).mainView;
      // The browser helper already owns the real push implementation; use a
      // replace here so this test can observe ordering without nesting spies.
      window.history.replaceState(state, title, next);
    });

    callAppMethod(app, "openWorkspaceTool", TERMINAL_PANEL_ID);

    expect(mainViewAtCommit).toBe("chat");
    expect(new URL(window.location.href).searchParams.get("view")).toBe("workspace");
    expect(new URL(window.location.href).searchParams.get("tool")).toBe(TERMINAL_PANEL_ID);
    expect(appState(app)).toMatchObject({ mainView: "workspace", workspaceTool: TERMINAL_PANEL_ID });
  });

  it.each(["chat", "navigation"] as const)("commits an explicit %s destination before applying the rendered selection", (view) => {
    installBrowserWindow("http://localhost/app?project=project-1&workspace=workspace-1&tool=core%3Aworkspace.terminal&view=workspace");
    const app = createDetachedApp();
    setAppState(app, {
      ...initialAppState(),
      selectedProject: project,
      selectedWorkspace: workspace,
      workspaces: [workspace],
      workspaceTool: TERMINAL_PANEL_ID,
      mainView: "workspace",
    });

    let mainViewAtCommit: ReturnType<typeof initialAppState>["mainView"] | undefined;
    vi.spyOn(window.history, "pushState").mockImplementation((state, title, next) => {
      mainViewAtCommit = appState(app).mainView;
      window.history.replaceState(state, title, next);
    });

    callAppMethod(app, "selectMainView", view);

    expect(mainViewAtCommit).toBe("workspace");
    expect(new URL(window.location.href).searchParams.get("view")).toBe(view);
    expect(appState(app).mainView).toBe(view);
  });

  it("commits settings navigation before applying the rendered dialog", () => {
    installBrowserWindow("http://localhost/app");
    const app = createDetachedApp();

    let settingsAtCommit: unknown;
    vi.spyOn(window.history, "pushState").mockImplementation(() => {
      settingsAtCommit = Reflect.get(app, "settingsSection");
    });

    callAppMethod(app, "openSettings", "packages");

    expect(settingsAtCommit).toBeUndefined();
    expect(Reflect.get(app, "settingsSection")).toBe("packages");
  });

  it("publishes a project destination before asynchronous route reconciliation", async () => {
    const previousProject: Project = { id: "project-old", name: "Old project", path: "/old", createdAt: "now" };
    const nextProject: Project = { id: "project-next", name: "Next project", path: "/next", createdAt: "now" };
    const previousWorkspace: Workspace = { id: "workspace-old", projectId: previousProject.id, path: "/old", label: "Old", isMain: true, effectiveConfig: {} };
    const previousSession: SessionInfo = { id: "session-old", cwd: previousWorkspace.path, path: "/old/.sessions/session-old", created: "now", modified: "now", messageCount: 0, firstMessage: "" };
    const browser = installBrowserWindow("http://localhost/app?project=project-old&workspace=workspace-old&session=session-old");
    const app = createDetachedApp();
    setAppState(app, {
      ...initialAppState(),
      projects: [previousProject, nextProject],
      selectedProject: previousProject,
      workspaces: [previousWorkspace],
      selectedWorkspace: previousWorkspace,
      sessions: [previousSession],
      selectedSession: previousSession,
      workspaceTool: "core:workspace.terminal",
      mainView: "chat",
    });

    let projectAtCommit: string | undefined;
    vi.spyOn(window.history, "pushState").mockImplementation((state, title, next) => {
      projectAtCommit = appState(app).selectedProject?.id;
      window.history.replaceState(state, title, next);
    });
    stubCommittedRouteRestore(app, () => {
      setAppState(app, {
        ...appState(app),
        selectedProject: nextProject,
        selectedWorkspace: undefined,
        workspaces: [],
        selectedSession: undefined,
        sessions: [],
      });
    });

    await callAsyncAppMethod(app, "selectProjectFromNavigation", nextProject);

    expect(projectAtCommit).toBe(previousProject.id);
    expect(browser.url.searchParams.get("project")).toBe(nextProject.id);
    expect(browser.url.searchParams.has("workspace")).toBe(false);
    expect(browser.url.searchParams.has("session")).toBe(false);
    expect(appState(app).selectedProject?.id).toBe(nextProject.id);
  });

  it("publishes a workspace destination before asynchronous session resolution", async () => {
    const project: Project = { id: "project-1", name: "Project", path: "/repo", createdAt: "now" };
    const previousWorkspace: Workspace = { id: "workspace-old", projectId: project.id, path: "/repo", label: "Old", isMain: true, effectiveConfig: {} };
    const nextWorkspace: Workspace = { id: "workspace-next", projectId: project.id, path: "/repo-next", label: "Next", isMain: false, effectiveConfig: {} };
    const previousSession: SessionInfo = { id: "session-old", cwd: previousWorkspace.path, path: "/repo/.sessions/session-old", created: "now", modified: "now", messageCount: 0, firstMessage: "" };
    const browser = installBrowserWindow("http://localhost/app?project=project-1&workspace=workspace-old&session=session-old&core.workspace.terminal--terminal=terminal-old");
    const app = createDetachedApp();
    setAppState(app, {
      ...initialAppState(),
      projects: [project],
      selectedProject: project,
      workspaces: [previousWorkspace, nextWorkspace],
      selectedWorkspace: previousWorkspace,
      sessions: [previousSession],
      selectedSession: previousSession,
      workspaceTool: "core:workspace.terminal",
      mainView: "chat",
    });

    let workspaceAtCommit: string | undefined;
    vi.spyOn(window.history, "pushState").mockImplementation((state, title, next) => {
      workspaceAtCommit = appState(app).selectedWorkspace?.id;
      window.history.replaceState(state, title, next);
    });
    stubCommittedRouteRestore(app, () => {
      setAppState(app, {
        ...appState(app),
        selectedWorkspace: nextWorkspace,
        sessions: [],
        selectedSession: undefined,
      });
    });

    await callAsyncAppMethod(app, "selectWorkspaceFromNavigation", nextWorkspace);

    expect(workspaceAtCommit).toBe(previousWorkspace.id);
    expect(browser.url.searchParams.get("workspace")).toBe(nextWorkspace.id);
    expect(browser.url.searchParams.has("session")).toBe(false);
    expect(browser.url.searchParams.has("core.workspace.terminal--terminal")).toBe(false);
    expect(appState(app).selectedWorkspace?.id).toBe(nextWorkspace.id);
  });

  it("keeps the loaded workspace list visible while a committed workspace route resolves sessions", async () => {
    const previousWorkspace: Workspace = { id: "workspace-old", projectId: project.id, path: "/repo", label: "Old", isMain: true, effectiveConfig: {} };
    const nextWorkspace: Workspace = { id: "workspace-next", projectId: project.id, path: "/repo-next", label: "Next", isMain: false, effectiveConfig: {} };
    const loadedWorkspaces = [previousWorkspace, nextWorkspace];
    const browser = installBrowserWindow(`http://localhost/app?project=${project.id}&workspace=${previousWorkspace.id}&view=chat`);
    const app = createDetachedApp();
    setAppState(app, {
      ...initialAppState(),
      projects: [project],
      selectedProject: project,
      workspaces: loadedWorkspaces,
      selectedWorkspace: previousWorkspace,
      workspaceTool: TERMINAL_PANEL_ID,
      mainView: "chat",
    });
    await markPluginLoadingReady(app);

    const workspaceReload = deferred<Workspace[]>();
    const sessionLoad = deferred<SessionInfo[]>();
    const loadWorkspaces = vi.fn().mockReturnValue(workspaceReload.promise);
    const loadSessions = vi.fn().mockReturnValue(sessionLoad.promise);
    const controller: unknown = Reflect.get(app, "workspaces");
    if (typeof controller !== "object" || controller === null) throw new Error("PiWebApp workspace controller was unavailable");
    if (!Reflect.set(controller, "api", { workspaceResolution: workspaceResolutionLoader(loadWorkspaces), sessions: loadSessions })) throw new Error("Could not stub workspace APIs");

    const selection = callAsyncAppMethod(app, "selectWorkspaceFromNavigation", nextWorkspace);
    await vi.waitFor(() => {
      expect(loadWorkspaces.mock.calls.length + loadSessions.mock.calls.length).toBeGreaterThan(0);
    });

    expect(browser.url.searchParams.get("workspace")).toBe(nextWorkspace.id);
    expect(loadWorkspaces).not.toHaveBeenCalled();
    expect(loadSessions).toHaveBeenCalledWith(nextWorkspace.path, "local");
    expect(appState(app).workspaces).toBe(loadedWorkspaces);
    expect(appState(app).selectedWorkspace).toBe(nextWorkspace);
    expect(appState(app).isLoadingWorkspaces).toBe(false);

    sessionLoad.resolve([]);
    await selection;
  });

  it("publishes a session destination before asynchronous transcript reconciliation", async () => {
    const project: Project = { id: "project-1", name: "Project", path: "/repo", createdAt: "now" };
    const workspace: Workspace = { id: "workspace-1", projectId: project.id, path: "/repo", label: "Main", isMain: true, effectiveConfig: {} };
    const previousSession: SessionInfo = { id: "session-old", cwd: workspace.path, path: "/repo/.sessions/session-old", created: "now", modified: "now", messageCount: 0, firstMessage: "" };
    const nextSession: SessionInfo = { id: "session-next", cwd: workspace.path, path: "/repo/.sessions/session-next", created: "now", modified: "now", messageCount: 0, firstMessage: "" };
    const browser = installBrowserWindow("http://localhost/app?project=project-1&workspace=workspace-1&session=session-old&core.workspace.terminal--terminal=terminal-1");
    const app = createDetachedApp();
    setAppState(app, {
      ...initialAppState(),
      projects: [project],
      selectedProject: project,
      workspaces: [workspace],
      selectedWorkspace: workspace,
      sessions: [previousSession, nextSession],
      selectedSession: previousSession,
      workspaceTool: "core:workspace.terminal",
      mainView: "chat",
    });

    let sessionAtCommit: string | undefined;
    vi.spyOn(window.history, "pushState").mockImplementation((state, title, next) => {
      sessionAtCommit = appState(app).selectedSession?.id;
      window.history.replaceState(state, title, next);
    });
    stubCommittedRouteRestore(app, () => {
      setAppState(app, { ...appState(app), selectedSession: nextSession });
    });
    expect(callAppMethod(app, "currentContributionQueryForState")).toMatchObject({
      "core.workspace.terminal--terminal": "terminal-1",
    });

    await callAsyncAppMethod(app, "selectSessionFromNavigation", nextSession);

    expect(sessionAtCommit).toBe(previousSession.id);
    expect(browser.url.searchParams.get("session")).toBe(nextSession.id);
    expect(browser.url.searchParams.get("core.workspace.terminal--terminal")).toBe("terminal-1");
    expect(appState(app).selectedSession?.id).toBe(nextSession.id);
  });

  it("keeps the loaded session list visible while a committed session route reconciles", async () => {
    const previousSession: SessionInfo = { id: "session-old", cwd: workspace.path, path: "/repo/.sessions/session-old", created: "now", modified: "now", messageCount: 0, firstMessage: "" };
    const nextSession: SessionInfo = { id: "session-next", cwd: workspace.path, path: "/repo/.sessions/session-next", created: "now", modified: "now", messageCount: 0, firstMessage: "" };
    const loadedSessions = [previousSession, nextSession];
    const browser = installBrowserWindow(`http://localhost/app?project=${project.id}&workspace=${workspace.id}&session=${previousSession.id}&view=chat`);
    const app = createDetachedApp();
    setAppState(app, {
      ...initialAppState(),
      projects: [project],
      selectedProject: project,
      workspaces: [workspace],
      selectedWorkspace: workspace,
      sessions: loadedSessions,
      selectedSession: previousSession,
      workspaceTool: TERMINAL_PANEL_ID,
      mainView: "chat",
    });
    await markPluginLoadingReady(app);

    const sessionListReload = deferred<SessionInfo[]>();
    const loadWorkspaces = vi.fn().mockResolvedValue([workspace]);
    const loadSessions = vi.fn().mockReturnValue(sessionListReload.promise);
    const workspaceController: unknown = Reflect.get(app, "workspaces");
    if (typeof workspaceController !== "object" || workspaceController === null) throw new Error("PiWebApp workspace controller was unavailable");
    if (!Reflect.set(workspaceController, "api", { workspaceResolution: workspaceResolutionLoader(loadWorkspaces), sessions: loadSessions })) throw new Error("Could not stub workspace APIs");

    const selectedSessionRefresh = deferred<undefined>();
    const sessionController: unknown = Reflect.get(app, "sessions");
    if (!(sessionController instanceof SessionController)) throw new Error("PiWebApp session controller was unavailable");
    const selectSession = vi.spyOn(sessionController, "selectSession").mockImplementation(async (session) => {
      callAppMethod(app, "setState", { selectedSession: session });
      await selectedSessionRefresh.promise;
    });

    const selection = callAsyncAppMethod(app, "selectSessionFromNavigation", nextSession);
    await vi.waitFor(() => {
      expect(loadSessions.mock.calls.length + selectSession.mock.calls.length).toBeGreaterThan(0);
    });

    expect(browser.url.searchParams.get("session")).toBe(nextSession.id);
    expect(loadWorkspaces).not.toHaveBeenCalled();
    expect(loadSessions).not.toHaveBeenCalled();
    expect(selectSession).toHaveBeenCalledTimes(1);
    expect(selectSession.mock.calls[0]?.[0]).toBe(nextSession);
    expect(selectSession.mock.calls[0]?.[1]?.updateUrl).toBe(false);
    expect(selectSession.mock.calls[0]?.[1]?.navigation).toBeDefined();
    expect(appState(app).sessions).toBe(loadedSessions);
    expect(appState(app).selectedSession).toBe(nextSession);

    selectedSessionRefresh.resolve(undefined);
    await selection;
  });

  it.each([false, true])("archives a session opened through its exact route (fallback: %s)", async (hasFallback) => {
    const selected: SessionInfo = { id: "abcdef-full", persisted: true, cwd: workspace.path, path: "/repo/selected.jsonl", created: "now", modified: "now", messageCount: 2, firstMessage: "Hello" };
    const fallback: SessionInfo = { ...selected, id: "next-session", path: "/repo/next.jsonl" };
    const browser = installBrowserWindow("http://localhost/app?project=project-1&workspace=workspace-1&session=abcdef-full");
    const app = createDetachedApp();
    setAppState(app, {
      ...initialAppState(), selectedProject: project, selectedWorkspace: workspace,
      workspaces: [workspace], selectedSession: selected, sessions: hasFallback ? [selected, fallback] : [selected],
    });
    const sessions: unknown = Reflect.get(app, "sessions");
    if (!(sessions instanceof SessionController)) throw new Error("Session controller unavailable");
    const archive = vi.fn().mockResolvedValue(undefined);
    Reflect.set(sessions, "api", { archive });
    const restore = vi.fn(() => { setAppState(app, { ...appState(app), selectedSession: hasFallback ? fallback : undefined }); });
    stubCommittedRouteRestore(app, restore);

    await sessions.archiveSession();

    expect(archive).toHaveBeenCalledWith(selected, "local");
    expect(browser.url.searchParams.get("session")).toBe(hasFallback ? fallback.id : null);
    expect(restore).toHaveBeenCalledOnce();
  });

  it.each([
    { change: undefined, accepted: true },
    { change: ["session", "different-session"], accepted: false },
    { change: ["session", "abcdef"], accepted: false },
    { change: ["session", "abcdef-full-extra"], accepted: false },
    { change: ["session", "abcdef-other-full"], accepted: false },
    { change: ["machine", "remote-1"], accepted: false },
    { change: ["project", "project-2"], accepted: false },
    { change: ["workspace", "workspace-2"], accepted: false },
  ] as const)("guards a tree fork from an exact route against $change", async ({ change, accepted }) => {
    const selected: SessionInfo = { id: "abcdef-full", persisted: true, cwd: workspace.path, path: "/repo/selected.jsonl", created: "now", modified: "now", messageCount: 2, firstMessage: "Hello" };
    const forked: SessionInfo = { ...selected, id: "forked-session", path: "/repo/forked.jsonl" };
    const browser = installBrowserWindow("http://localhost/app?project=project-1&workspace=workspace-1&session=abcdef-full");
    const app = createDetachedApp();
    setAppState(app, {
      ...initialAppState(), selectedProject: project, selectedWorkspace: workspace,
      workspaces: [workspace], selectedSession: selected, sessions: [selected],
      treeDialog: { nodes: [], activeLeafId: "leaf", activePathIds: ["leaf"] },
    });
    const sessions: unknown = Reflect.get(app, "sessions");
    if (!(sessions instanceof SessionController)) throw new Error("Session controller unavailable");
    const completion = deferred<{ cancelled: false; session: SessionInfo }>();
    Reflect.set(sessions, "api", { forkTree: () => completion.promise });
    const restore = vi.fn(() => { setAppState(app, { ...appState(app), selectedSession: forked }); });
    stubCommittedRouteRestore(app, restore);

    const fork = sessions.forkFromTree("leaf");
    if (change !== undefined) {
      const next = new URL(window.location.href);
      next.searchParams.set(change[0], change[1]);
      window.history.pushState({}, "", next);
    }
    const pendingUrl = browser.url.href;
    completion.resolve({ cancelled: false, session: forked });
    await fork;

    if (accepted) {
      expect(browser.url.searchParams.get("session")).toBe(forked.id);
      expect(restore).toHaveBeenCalledOnce();
    } else {
      expect(browser.url.href).toBe(pendingUrl);
      expect(restore).not.toHaveBeenCalled();
    }
    expect(appState(app).sessions).toContainEqual(forked);
  });

  it("publishes Chat before starting a session from another workspace view", async () => {
    const previousSession: SessionInfo = { id: "session-old", cwd: workspace.path, path: "/repo/.sessions/session-old", created: "now", modified: "now", messageCount: 0, firstMessage: "" };
    const browser = installBrowserWindow("http://localhost/app?project=project-1&workspace=workspace-1&session=session-old&tool=core%3Aworkspace.terminal&view=workspace");
    const app = createDetachedApp();
    setAppState(app, {
      ...initialAppState(),
      selectedProject: project,
      selectedWorkspace: workspace,
      workspaces: [workspace],
      selectedSession: previousSession,
      sessions: [previousSession],
      workspaceTool: "core:workspace.terminal",
      mainView: "workspace",
    });
    const sessions: unknown = Reflect.get(app, "sessions");
    if (!(sessions instanceof SessionController)) throw new Error("PiWebApp session controller was unavailable");
    let viewAtStart: string | null = null;
    vi.spyOn(sessions, "beginSessionStart").mockImplementation(() => {
      viewAtStart = browser.url.searchParams.get("view");
      return undefined;
    });

    await callAsyncAppMethod(app, "startSessionAndOpenChat");

    expect(viewAtStart).toBe("chat");
    expect(browser.url.searchParams.get("view")).toBe("chat");
    expect(browser.url.searchParams.get("session")).toBe(previousSession.id);
  });

  it("does not focus a selection after Back/Forward supersedes it", async () => {
    const app = createApp();
    const focusNavigationTarget = vi.fn();
    if (!Reflect.set(app, "focusNavigationTarget", focusNavigationTarget)) throw new Error("Could not stub navigation focus");
    if (!Reflect.set(app, "restoreRoute", () => Promise.resolve(true))) throw new Error("Could not stub popstate route restore");
    let releaseAction: (() => void) | undefined;
    const action = new Promise<void>((resolve) => { releaseAction = resolve; });

    const selection = callAppMethod(app, "selectNavigationItem", "sessions", "chat", () => action);
    await Promise.resolve();
    callAppMethod(app, "onPopState");
    releaseAction?.();
    await selection;

    expect(focusNavigationTarget).not.toHaveBeenCalled();
  });

  it("recovers a pending start after focus and a later view change", async () => {
    const previousSession: SessionInfo = { id: "session-old", cwd: workspace.path, path: "/repo/.sessions/session-old", created: "now", modified: "now", messageCount: 0, firstMessage: "" };
    const started: SessionInfo = { id: "session-started", cwd: workspace.path, path: "/repo/.sessions/session-started", created: "now", modified: "now", messageCount: 0, firstMessage: "" };
    const browser = installBrowserWindow(`http://localhost/app?project=project-1&workspace=workspace-1&session=session-old&tool=${encodeURIComponent(TERMINAL_PANEL_ID)}&view=workspace`);
    const app = createDetachedApp();
    await installTestTerminalComposition(app, "local");
    setAppState(app, {
      ...initialAppState(),
      projects: [project],
      selectedProject: project,
      workspaces: [workspace],
      selectedWorkspace: workspace,
      sessions: [previousSession],
      selectedSession: previousSession,
      workspaceTool: TERMINAL_PANEL_ID,
      mainView: "workspace",
    });
    if (!Reflect.set(app, "restoreRouteFor", (route: { sessionId?: string }) => {
      if (route.sessionId === started.id) setAppState(app, { ...appState(app), selectedSession: started });
      return Promise.resolve();
    })) throw new Error("Could not stub pending-session route recovery");
    const startRequest = deferred<SessionInfo>();
    const sessions: unknown = Reflect.get(app, "sessions");
    if (!(sessions instanceof SessionController)) throw new Error("PiWebApp session controller was unavailable");
    if (!Reflect.set(sessions, "api", { startSession: () => startRequest.promise })) throw new Error("Could not stub session start API");

    await callAsyncAppMethod(app, "startSessionAndOpenChat");
    expect(browser.url.searchParams.get("view")).toBe("chat");
    callAppMethod(app, "selectMainView", "workspace");
    startRequest.resolve(started);
    await vi.waitFor(() => { expect(appState(app).sessions[0]?.id).toBe(started.id); });

    expect(appState(app).sessions.map((session) => session.id)).toEqual([started.id, previousSession.id]);
    await vi.waitFor(() => { expect(appState(app).selectedSession?.id).toBe(started.id); });
    expect(browser.url.searchParams.get("session")).toBe(started.id);
    expect(browser.url.searchParams.get("view")).toBe("workspace");
  });

  it.each(["view", "tool", "session", "workspace"] as const)("reconciles cached recreation through the host guard after a newer %s destination", async (change) => {
    const cached = markCachedNewSessionInfo({ id: "cached-missing", cwd: workspace.path, path: "/repo/cached-missing", created: "now", modified: "now", messageCount: 0, firstMessage: "" });
    const replacement: SessionInfo = { ...cached, id: "cached-replacement", path: "/repo/cached-replacement" };
    const initialTool = change === "tool" ? undefined : TERMINAL_PANEL_ID;
    const browser = installBrowserWindow(`http://localhost/app?project=project-1&workspace=workspace-1&session=${cached.id}${initialTool === undefined ? "" : `&tool=${encodeURIComponent(initialTool)}`}&view=chat`);
    const app = createDetachedApp();
    await installTestTerminalComposition(app, "local");
    await markPluginLoadingReady(app);
    setAppState(app, { ...initialAppState(), projects: [project], selectedProject: project, workspaces: [workspace], selectedWorkspace: workspace, sessions: [cached], workspaceTool: initialTool, mainView: "chat" });
    vi.spyOn(app, "requestUpdate").mockImplementation(() => undefined);
    const sessions: unknown = Reflect.get(app, "sessions");
    if (!(sessions instanceof SessionController)) throw new Error("Missing session controller");
    const creation = deferred<SessionInfo>();
    const startSession = vi.fn(() => creation.promise);
    const connectedSessionIds: string[] = [];
    const socket: SessionEventSocket = { connect: (session) => { connectedSessionIds.push(session.id); }, setHandler: () => undefined, reconnect: () => undefined, close: () => undefined };
    const sessionKey = (id: string) => machineSessionKey("local", id);
    if (!Reflect.set(sessions, "socket", socket)
      || !Reflect.set(sessions, "notifications", undefined)
      || !Reflect.set(sessions, "api", {
        ...defaultApi,
        startSession,
        transcriptSnapshot: (session: Parameters<typeof defaultApi.transcriptSnapshot>[0]) => session.id === cached.id
          ? Promise.reject(new Error("Session not found")) : Promise.resolve({
            page: { messages: [], start: 0, total: 0 },
            status: { sessionId: replacement.id, isStreaming: false, isCompacting: false, isBashRunning: false, pendingMessageCount: 0, queuedMessages: [], tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }, cost: 0 },
            seq: 0, partial: null,
          }),
        thinkingLevels: () => Promise.resolve({ levels: [] }),
      })) throw new Error("Could not stub session boundaries");
    // Keep the real publication/ownership guard; isolate only destination loading
    // to the controller so this test needs no workspace/network bootstrap.
    const restore = vi.fn(async () => {
      expect(browser.url.searchParams.get("session")).toBe(replacement.id);
      const target = appState(app).sessions[0];
      if (target === undefined) throw new Error("Missing replacement session");
      await sessions.selectSession(target, { updateUrl: false });
    });
    if (!Reflect.set(app, "restoreRouteFor", restore)) throw new Error("Could not stub destination loading");
    rememberCachedNewSession(cached);
    saveDraft(sessionKey(cached.id), "carried draft");
    const attachment: PendingAttachment = { id: "recreation-file", kind: "file", name: "notes.txt", mimeType: "text/plain", data: "aGk=", size: 2 };
    saveStagedAttachments(sessionKey(cached.id), [attachment]);
    try {
      const selecting = sessions.selectSession(cached, { updateUrl: false });
      await vi.waitFor(() => { expect(startSession).toHaveBeenCalledOnce(); });
      if (change === "view") callAppMethod(app, "selectMainView", "workspace");
      else if (change === "tool") callAppMethod(app, "publishWorkspaceTool", TERMINAL_PANEL_ID);
      else {
        const destination = new URL(browser.url);
        destination.searchParams.set(change, `newer-${change}`);
        browser.navigate(destination.href);
      }
      const latest = new URL(browser.url);
      if (change === "view" || change === "tool") {
        expect(latest.searchParams.get("view")).toBe("workspace");
        expect(latest.searchParams.get("tool")).toBe(TERMINAL_PANEL_ID);
      }
      creation.resolve(replacement);
      await selecting;

      expect(appState(app).sessions.map((session) => session.id)).toEqual([replacement.id]);
      expect(loadCachedNewSessions().map((session) => session.id)).toEqual([replacement.id]);
      expect(loadDraft(sessionKey(cached.id))).toBe("");
      expect(loadDraft(sessionKey(replacement.id))).toBe("carried draft");
      expect(loadStagedAttachments(sessionKey(cached.id))).toEqual([]);
      expect(loadStagedAttachments(sessionKey(replacement.id))).toEqual([attachment]);
      if (change === "view" || change === "tool") {
        expect(restore).toHaveBeenCalledOnce();
        expect(browser.url.searchParams.get("session")).toBe(replacement.id);
        expect(appState(app).selectedSession?.id).toBe(replacement.id);
        expect(appState(app).mainView).toBe("workspace");
        expect(appState(app).workspaceTool).toBe(TERMINAL_PANEL_ID);
        expect(appState(app).error).toBe("");
        expect(connectedSessionIds).toEqual([cached.id, replacement.id]);
        expect(browser.url.searchParams.get("tool")).toBe(latest.searchParams.get("tool"));
        expect(browser.url.searchParams.get("view")).toBe(latest.searchParams.get("view"));
      } else {
        expect(restore).not.toHaveBeenCalled();
        expect(browser.url.href).toBe(latest.href);
        expect(appState(app).selectedSession).toBeUndefined();
      }
    } finally {
      sessions.dispose();
      clearStagedAttachments(sessionKey(cached.id));
      clearStagedAttachments(sessionKey(replacement.id));
    }
  });

  it("does not focus a selection after a newer main-view navigation", async () => {
    const browser = installBrowserWindow("http://localhost/app?project=project-1&workspace=workspace-1&tool=core%3Aworkspace.terminal&view=workspace");
    const app = createDetachedApp();
    setAppState(app, {
      ...initialAppState(),
      selectedProject: project,
      selectedWorkspace: workspace,
      workspaces: [workspace],
      workspaceTool: "core:workspace.terminal",
      mainView: "workspace",
    });
    const focusNavigationTarget = vi.fn();
    if (!Reflect.set(app, "focusNavigationTarget", focusNavigationTarget)) throw new Error("Could not stub navigation focus");
    let releaseAction: (() => void) | undefined;
    const action = new Promise<void>((resolve) => { releaseAction = resolve; });

    const selection = callAppMethod(app, "selectNavigationItem", "sessions", "chat", () => action);
    await Promise.resolve();
    callAppMethod(app, "selectMainView", "chat");
    releaseAction?.();
    await selection;

    expect(browser.url.searchParams.get("view")).toBe("chat");
    expect(focusNavigationTarget).not.toHaveBeenCalled();
  });

  // Mobile topology and loading transitions are covered through the real
  // WorkspaceController in PiWebApp.mobileNavigation.test.ts.
  it("keeps the desktop workspace step after selecting a single-workspace project", async () => {
    const app = createApp();
    const shell: unknown = Reflect.get(app, "appShell");
    if (!(shell instanceof AppShellController)) throw new Error("App shell unavailable");
    shell.isMobileNavigationLayout = false;
    const focusNavigationTarget = vi.fn();
    if (!Reflect.set(app, "focusNavigationTarget", focusNavigationTarget)) throw new Error("Could not stub navigation focus");
    if (!Reflect.set(app, "withChatScrollTransition", async (action: () => Promise<void>) => { await action(); })) throw new Error("Could not stub navigation transition");
    // The previous project's count must not determine the next project's step.
    setAppState(app, { ...initialAppState(), selectedProject: project, selectedWorkspace: workspace, workspaces: [workspace, { ...workspace, id: "previous-other" }] });
    await callAsyncAppMethod(app, "selectNavigationItem", "projects", "workspaces", async () => {
      await Promise.resolve();
      const loadedWorkspace = { ...workspace, id: "loaded-workspace" };
      setAppState(app, { ...appState(app), workspaces: [loadedWorkspace], selectedWorkspace: loadedWorkspace });
    });
    expect(focusNavigationTarget).toHaveBeenCalledWith("workspaces", expect.any(Function));
  });

  it.each(["success", "unavailable"] as const)("opens the restored session before advancing to Chat (%s)", async (outcome) => {
    const app = createDetachedApp();
    const previous: SessionInfo = { id: "previous", cwd: workspace.path, path: "/repo/previous.jsonl", created: "now", modified: "now", messageCount: 0, firstMessage: "" };
    const archived = { ...previous, id: "archived", path: "/repo/archived.jsonl", archived: true };
    const restored: SessionInfo = { ...archived };
    delete restored.archived;
    setAppState(app, { ...initialAppState(), selectedProject: project, selectedWorkspace: workspace, selectedSession: previous, sessions: [previous, archived], mainView: "navigation" });
    const restore = vi.spyOn(SessionController.prototype, "restoreSession").mockResolvedValue(outcome === "success" ? restored : undefined);
    const select = vi.fn((session: SessionInfo) => {
      setAppState(app, { ...appState(app), selectedSession: session });
      return Promise.resolve(true);
    });
    Reflect.set(app, "selectSessionFromNavigation", select);
    const focus = vi.fn(() => { expect(appState(app).selectedSession?.id).toBe(restored.id); });
    Reflect.set(app, "focusNavigationTarget", focus);
    const transition = vi.fn((action: () => Promise<void>) => action());
    Reflect.set(app, "withChatScrollTransition", transition);
    setVerifiedPluginMode(app, "local", "recovery-disabled");
    const { host, panel } = await mountStandardSidebar(app);
    const archivedGroup = panel.shadowRoot?.querySelector<HTMLButtonElement>('#navigation-sessions h3 button[aria-expanded="false"]');
    expect(archivedGroup).toBeInstanceOf(HTMLButtonElement);
    archivedGroup?.click();
    await panel.updateComplete;
    const actions = panel.shadowRoot?.querySelector<HTMLButtonElement>('[data-archived="true"] .ui-nav-row-action');
    expect(actions).toBeInstanceOf(HTMLButtonElement);
    actions?.click();

    // Render the host-owned menu in this detached app fixture, without opening a native popover.
    const menuHost = document.createElement("div");
    host.after(menuHost);
    await vi.waitFor(() => {
      render(callAppMethod(app, "renderSidebarRowActions"), menuHost);
      expect(menuHost.querySelector("navigation-row-menu")).toBeInstanceOf(LitElement);
    });
    const menu = menuHost.querySelector("navigation-row-menu");
    if (!(menu instanceof LitElement)) throw new Error("Session actions menu not rendered");
    await menu.updateComplete;
    const restoreButton = [...menu.shadowRoot?.querySelectorAll<HTMLButtonElement>("button") ?? []]
      .find((button) => button.textContent.trim() === "Restore");
    expect(restoreButton).toBeInstanceOf(HTMLButtonElement);
    restoreButton?.click();
    expect(transition).toHaveBeenCalledOnce();
    await transition.mock.results[0]?.value;

    expect(restore).toHaveBeenCalledWith(archived);
    if (outcome === "success") {
      expect(select).toHaveBeenCalledWith(restored);
      expect(focus).toHaveBeenCalledWith("chat", expect.any(Function));
    } else {
      expect(select).not.toHaveBeenCalled();
      expect(focus).not.toHaveBeenCalled();
      expect(appState(app).selectedSession).toBe(previous);
    }
    render(null, menuHost);
    render(null, host);
  });

  it("does not focus a navigation target when its guarded navigation is rejected", async () => {
    const app = createApp();
    const focusNavigationTarget = vi.fn();
    if (!Reflect.set(app, "focusNavigationTarget", focusNavigationTarget)) throw new Error("Could not stub navigation focus");
    if (!Reflect.set(app, "withChatScrollTransition", async (action: () => Promise<void>) => { await action(); })) throw new Error("Could not stub navigation transition");

    await callAsyncAppMethod(app, "selectNavigationItem", "projects", "workspaces", () => Promise.resolve(false));

    expect(focusNavigationTarget).not.toHaveBeenCalled();
  });

  it.each([false, true])("finalizes a runtime terminal destination after real workspace recovery (missing target: %s)", async (missingTarget) => {
    const previousProject: Project = { id: "project-old", name: "Old project", path: "/old", createdAt: "now" };
    const nextProject: Project = { id: "project-next", name: "Next project", path: "/next", createdAt: "now" };
    const previousWorkspace: Workspace = { id: "workspace-old", projectId: previousProject.id, path: "/old", label: "Old", isMain: true, effectiveConfig: {} };
    const nextWorkspace: Workspace = { id: "workspace-next", projectId: nextProject.id, path: "/next", label: "Next", isMain: true, effectiveConfig: {} };
    const browser = installBrowserWindow("http://localhost/app?project=project-old&workspace=workspace-old&view=chat");
    const app = createDetachedApp();
    setAppState(app, {
      ...initialAppState(),
      projects: [previousProject, nextProject],
      selectedProject: previousProject,
      workspaces: [previousWorkspace],
      selectedWorkspace: previousWorkspace,
      workspaceTool: TERMINAL_PANEL_ID,
      mainView: "chat",
    });

    let workspaceAtCommit: string | undefined;
    vi.spyOn(window.history, "pushState").mockImplementation((state, title, next) => {
      workspaceAtCommit = appState(app).selectedWorkspace?.id;
      window.history.replaceState(state, title, next);
    });
    const session = runtimeRecoverySession(nextWorkspace);
    const sessions = await installRuntimeRecoveryBoundaries(app, () => Promise.resolve(missingTarget ? [] : [nextWorkspace]), session);

    await callAsyncAppMethod(app, "navigateRuntimeWorkspaceContribution", "local", nextWorkspace, {
      contributionId: TERMINAL_PANEL_ID,
      query: { terminal: "terminal-next", start: undefined },
    }, {
      selection: { machineId: "local", projectId: previousProject.id, workspaceId: previousWorkspace.id, view: "chat" },
      url: window.location.href,
    });

    expect(workspaceAtCommit).toBe(previousWorkspace.id);
    expect(browser.url.searchParams.get("project")).toBe(nextProject.id);
    expect(browser.url.searchParams.get("workspace")).toBe(missingTarget ? null : nextWorkspace.id);
    expect(browser.url.searchParams.get("session")).toBe(missingTarget ? null : session.id);
    expect(appState(app).selectedWorkspace?.id).toBe(missingTarget ? undefined : nextWorkspace.id);
    expect(appState(app).selectedSession?.id).toBe(missingTarget ? undefined : session.id);
    if (!missingTarget) {
      expect(browser.url.searchParams.get("view")).toBe("workspace");
      expect(browser.url.searchParams.get("pi-web.terminal.workspace.terminal--terminal")).toBe("terminal-next");
    } else {
      expect(browser.url.searchParams.has("pi-web.terminal.workspace.terminal--terminal")).toBe(false);
    }
    sessions.dispose();
  });

  it.each([false, true])("preserves newer navigation when runtime workspace recovery settles (superseded: %s)", async (superseded) => {
    const browser = installBrowserWindow("http://localhost/app?project=project-old&workspace=workspace-old&view=chat");
    const app = createDetachedApp();
    const previousProject: Project = { id: "project-old", name: "Old project", path: "/old", createdAt: "now" };
    const nextProject: Project = { id: "project-next", name: "Next project", path: "/next", createdAt: "now" };
    const previousWorkspace: Workspace = { id: "workspace-old", projectId: previousProject.id, path: "/old", label: "Old", isMain: true, effectiveConfig: {} };
    const nextWorkspace: Workspace = { id: "workspace-next", projectId: nextProject.id, path: "/next", label: "Next", isMain: true, effectiveConfig: {} };
    setAppState(app, {
      ...initialAppState(),
      projects: [previousProject, nextProject],
      selectedProject: previousProject,
      workspaces: [previousWorkspace],
      selectedWorkspace: previousWorkspace,
      workspaceTool: TERMINAL_PANEL_ID,
      mainView: "chat",
    });
    const workspaceLoad = deferred<Workspace[]>();
    const loadWorkspaces = vi.fn(() => workspaceLoad.promise);
    const session = runtimeRecoverySession(nextWorkspace);
    const sessions = await installRuntimeRecoveryBoundaries(app, loadWorkspaces, session);

    const opening = callAsyncAppMethod(app, "navigateRuntimeWorkspaceContribution", "local", nextWorkspace, {
      contributionId: TERMINAL_PANEL_ID,
      query: { terminal: "terminal-old", start: undefined },
    }, {
      selection: { machineId: "local", projectId: previousProject.id, workspaceId: previousWorkspace.id, view: "chat" },
      url: window.location.href,
    });
    await vi.waitFor(() => { expect(loadWorkspaces).toHaveBeenCalledOnce(); });
    if (superseded) {
      browser.navigate("http://localhost/app?view=chat");
      await callAsyncAppMethod(app, "restoreRouteFor", { view: "chat" }, false);
    } else {
      browser.navigate(`http://localhost/app?project=project-next&workspace=workspace-next&tool=${encodeURIComponent(TERMINAL_PANEL_ID)}&view=workspace&pi-web.terminal.workspace.terminal--terminal=terminal-new`);
    }
    const latestUrl = browser.url.href;
    const replace = vi.spyOn(window.history, "replaceState").mockClear();
    workspaceLoad.resolve([nextWorkspace]);
    await opening;

    if (superseded) {
      expect(browser.url.href).toBe(latestUrl);
      expect(replace).not.toHaveBeenCalled();
      expect(appState(app).selectedProject).toBeUndefined();
    } else {
      expect(browser.url.searchParams.get("pi-web.terminal.workspace.terminal--terminal")).toBe("terminal-new");
      expect(browser.url.searchParams.get("session")).toBe(session.id);
      expect(appState(app).selectedSession?.id).toBe(session.id);
    }
    sessions.dispose();
  });

  it("keeps a newer contribution query when remembered machine navigation settles", async () => {
    const browser = installBrowserWindow("http://localhost/app?project=project-a&workspace=workspace-a&view=chat");
    const app = createDetachedApp();
    const machineA: Machine = { id: "local", name: "Machine A", kind: "local", createdAt: "now", updatedAt: "now" };
    const machineB: Machine = { id: "remote-b", name: "Machine B", kind: "remote", createdAt: "now", updatedAt: "now" };
    const projectA: Project = { id: "project-a", name: "Project A", path: "/repo-a", createdAt: "now" };
    const projectB: Project = { id: "project-b", name: "Project B", path: "/repo-b", createdAt: "now" };
    const workspaceA: Workspace = { id: "workspace-a", projectId: projectA.id, path: "/repo-a", label: "A", isMain: true, effectiveConfig: {} };
    const workspaceB: Workspace = { id: "workspace-b", projectId: projectB.id, path: "/repo-b", label: "B", isMain: true, effectiveConfig: {} };
    setAppState(app, {
      ...initialAppState(),
      machines: [machineA, machineB],
      selectedMachine: machineA,
      projects: [projectA],
      selectedProject: projectA,
      workspaces: [workspaceA],
      selectedWorkspace: workspaceA,
      workspaceTool: "core:workspace.terminal",
      mainView: "chat",
    });
    rememberMachineNavigationSnapshot(app, {
      machineId: machineB.id,
      projectId: projectB.id,
      workspaceId: workspaceB.id,
      tool: "core:workspace.terminal",
      view: "chat",
      surface: { contributionQuery: { "browser-only.workspace.panel--file": "old.ts" } },
    });
    let resolveRestore: (() => void) | undefined;
    let restoreStarted = false;
    const restore = new Promise<void>((resolve) => { resolveRestore = resolve; });
    if (!Reflect.set(app, "restoreRouteFor", () => {
      restoreStarted = true;
      setAppState(app, {
        ...appState(app),
        selectedMachine: machineB,
        projects: [projectB],
        selectedProject: projectB,
        workspaces: [workspaceB],
        selectedWorkspace: workspaceB,
        selectedSession: undefined,
        error: "",
      });
      return restore;
    })) throw new Error("Could not stub machine route recovery");

    const navigation = callAsyncAppMethod(app, "selectMachineWithMemory", machineB);
    await vi.waitFor(() => { expect(restoreStarted).toBe(true); });
    browser.navigate("http://localhost/app?machine=remote-b&project=project-b&workspace=workspace-b&view=chat&browser-only.workspace.panel--file=new.ts");
    resolveRestore?.();
    await navigation;

    expect(browser.url.searchParams.get("browser-only.workspace.panel--file")).toBe("new.ts");
  });

  it.each([false, true])("loads session messages before plugins finish (tool route: %s)", async (withTool) => {
    const session = runtimeRecoverySession(workspace);
    const browser = installBrowserWindow(`http://localhost/app?project=${project.id}&workspace=${workspace.id}&session=${session.id}&view=chat${withTool ? "&tool=delayed%3Apanel" : ""}`);
    const app = createDetachedApp();
    setAppState(app, { ...initialAppState(), projects: [project] });
    const sessions = await installRuntimeRecoveryBoundaries(app, () => Promise.resolve([workspace]), session);
    const sessionApi: unknown = Reflect.get(sessions, "api");
    if (typeof sessionApi !== "object" || sessionApi === null) throw new Error("Missing session API");
    const loadSnapshot: unknown = Reflect.get(sessionApi, "transcriptSnapshot");
    if (typeof loadSnapshot !== "function") throw new Error("Missing transcript API");
    const transcriptSnapshot = vi.fn((...args: unknown[]): unknown => Reflect.apply(loadSnapshot, sessionApi, args));
    if (!Reflect.set(sessionApi, "transcriptSnapshot", transcriptSnapshot)) throw new Error("Could not observe transcript loading");
    const pluginsReady = deferred<undefined>();
    const loadPlugins = vi.fn(() => pluginsReady.promise);
    if (!Reflect.set(app, "loadPluginsForSelectedMachine", loadPlugins)) throw new Error("Could not stub plugin loading");
    let settled = false;
    const restoring = callAsyncAppMethod(app, "restoreRoute", false).then(() => { settled = true; });
    try {
      await vi.waitFor(() => { expect(sessions.isChatLoadDeferred).toBe(true); });
      // Detached route fixtures have no shell paint loop. Start the independent
      // chat load explicitly, as the mounted shell does after the list paints.
      await sessions.loadSelectedSession();
      expect(transcriptSnapshot).toHaveBeenCalledOnce();
      expect(appState(app).selectedSession?.id).toBe(session.id);
      expect(loadPlugins).toHaveBeenCalledOnce();
      if (withTool) {
        expect(settled).toBe(false);
        await appPluginRegistry(app).register({
          id: "delayed",
          plugin: {
            apiVersion: 4,
            name: "Delayed",
            activate: () => ({ contributions: { workspacePanels: [{ id: "panel", title: "Delayed", render: () => html`<p>Ready</p>` }] } }),
          },
        });
      } else {
        await restoring;
        expect(settled).toBe(true);
      }
      pluginsReady.resolve(undefined);
      await restoring;
      expect(settled).toBe(true);
      if (withTool) expect(appState(app).workspaceTool).toBe("delayed:panel");
      expect(browser.url.searchParams.get("session")).toBe(session.id);
    } finally {
      pluginsReady.resolve(undefined);
      await restoring;
      sessions.dispose();
    }
  });

  it.each(["", "&project=missing-project"])("ignores an obsolete machine restore after navigating away and back (%s)", async (oldProjectQuery) => {
    const localMachine: Machine = { id: "local", name: "Local", kind: "local", createdAt: "now", updatedAt: "now" };
    const browser = installBrowserWindow(`http://localhost/app?machine=${remoteMachine.id}&view=chat${oldProjectQuery}`);
    const app = createDetachedApp();
    setAppState(app, { ...initialAppState(), machines: [localMachine, remoteMachine], selectedMachine: localMachine });
    const session = runtimeRecoverySession(workspace);
    const sessions = await installRuntimeRecoveryBoundaries(app, () => Promise.resolve([workspace]), session);
    await markPluginLoadingReady(app, [remoteMachine.id]);
    // Keep machine/project/selection orchestration real; suppress unrelated
    // background sockets, health probes, and status polling.
    for (const name of ["connectRealtime", "schedulePiWebStatusRefresh"]) {
      if (!Reflect.set(app, name, () => undefined)) throw new Error(`Could not stub ${name}`);
    }
    const machines: unknown = Reflect.get(app, "machines");
    if (typeof machines !== "object" || machines === null) throw new Error("Missing machine controller");
    for (const name of ["refreshMachineHealth", "refreshMachineRuntime"]) {
      if (!Reflect.set(machines, name, () => Promise.resolve())) throw new Error(`Could not stub ${name}`);
    }
    const oldProjects = deferred<Project[]>();
    const loadProjects = vi.spyOn(defaultApi, "projects")
      .mockReturnValueOnce(oldProjects.promise)
      .mockResolvedValue([project]);
    const oldRestore = callAsyncAppMethod(app, "restoreRoute", false);
    try {
      await vi.waitFor(() => { expect(loadProjects).toHaveBeenCalledTimes(1); });
      browser.navigate("http://localhost/app?view=chat");
      await callAsyncAppMethod(app, "restoreRoute", false);
      browser.navigate(`http://localhost/app?machine=${remoteMachine.id}&project=${project.id}&workspace=${workspace.id}&session=${session.id}&view=chat`);
      await callAsyncAppMethod(app, "restoreRoute", false);
      expect(loadProjects).toHaveBeenCalledTimes(3);
      expect(appState(app).selectedSession?.id).toBe(session.id);
      const latestUrl = browser.url.href;
      oldProjects.resolve([project]);
      await oldRestore;
      expect(appState(app).selectedProject?.id).toBe(project.id);
      expect(appState(app).selectedWorkspace?.id).toBe(workspace.id);
      expect(appState(app).selectedSession?.id).toBe(session.id);
      expect(browser.url.href).toBe(latestUrl);
      expect(callAppMethod(app, "visibleBrowserErrorsForCurrentRoute", appState(app))).toEqual([]);
    } finally {
      oldProjects.resolve([project]);
      await oldRestore;
      sessions.dispose();
    }
  });

  it("preserves a missing project route while clearing its workspace surface", async () => {
    const browser = installBrowserWindow("http://localhost/app?project=missing-project&workspace=missing-workspace&view=chat&browser-only.workspace.panel--file=missing.ts");
    const app = createDetachedApp();
    setAppState(app, {
      ...initialAppState(),
      projects: [project],
      selectedProject: project,
      selectedWorkspace: workspace,
      workspaces: [workspace],
      workspaceTool: "core:workspace.terminal",
      mainView: "chat",
    });
    await markPluginLoadingReady(app);

    await callAsyncAppMethod(app, "restoreRoute", false);

    expect(appState(app).selectedProject).toBeUndefined();
    expect(appState(app).selectedWorkspace).toBeUndefined();
    expect(browser.url.searchParams.get("project")).toBe("missing-project");
    expect(browser.url.searchParams.get("workspace")).toBe("missing-workspace");
    expect(browser.url.searchParams.get("browser-only.workspace.panel--file")).toBe("missing.ts");
    expect(browser.replaced).toEqual([]);
    expect(callAppMethod(app, "visibleBrowserErrorsForCurrentRoute", appState(app))).toEqual([
      expect.objectContaining({ message: "Project not found: missing-project" }),
    ]);
    for (const language of ["en-XA", "ar-XB"]) {
      await localization.setPreferences({ language, formatLocale: "en" });
      const display = callAppMethod(app, "sessionEmptyMessage");
      expect(display).not.toBe("Project not found: missing-project");
      expect(display).toContain("missing-project");
      if (typeof display !== "string") throw new Error("Expected route feedback");
      await expectWorkspaceContentError(app, display);
      expect(Object.values(appState(app).browserErrors)[0]?.displayMessage?.()).toBe(display);
    }
  });

  it("preserves a missing session route while retaining its workspace", async () => {
    const browser = installBrowserWindow("http://localhost/app?project=project-1&workspace=workspace-1&session=deleted-session&view=chat");
    const app = createDetachedApp();
    setAppState(app, {
      ...initialAppState(),
      projects: [project],
      selectedProject: project,
      workspaces: [workspace],
      selectedWorkspace: workspace,
      sessions: [],
      workspaceTool: "core:workspace.terminal",
      mainView: "chat",
    });
    await markPluginLoadingReady(app);
    stubWorkspaceProjectSelection(app, () => {
      setAppState(app, {
        ...appState(app),
        selectedProject: project,
        selectedWorkspace: workspace,
        workspaces: [workspace],
        sessions: [],
        selectedSession: undefined,
      });
    });

    await callAsyncAppMethod(app, "restoreRoute", false);

    expect(browser.url.searchParams.get("project")).toBe(project.id);
    expect(browser.url.searchParams.get("workspace")).toBe(workspace.id);
    expect(browser.url.searchParams.get("session")).toBe("deleted-session");
    expect(browser.replaced).toEqual([]);
    expect(appState(app).selectedSession).toBeUndefined();
  });

  it.each([
    ["missing workspace", "Workspace not found: workspace-1"],
    ["missing session", "Session not found: requested-session"],
    ["workspace load failure", "workspaces offline"],
    ["session list failure", "sessions offline"],
  ])("preserves the complete requested URL for %s", async (scenario, message) => {
    const browser = installBrowserWindow("http://localhost/app?project=project-1&workspace=workspace-1&session=requested-session&view=chat&files.workspace.files--file=keep.ts#anchor");
    const destination = browser.url.href;
    const app = createDetachedApp();
    setAppState(app, { ...initialAppState(), projects: [project] });
    await markPluginLoadingReady(app);
    const controller: unknown = Reflect.get(app, "workspaces");
    if (typeof controller !== "object" || controller === null) throw new Error("Missing workspace controller");
    Reflect.set(controller, "api", {
      workspaceResolution: workspaceResolutionLoader(scenario === "workspace load failure"
        ? vi.fn().mockRejectedValue(new Error(message))
        : vi.fn().mockResolvedValue(scenario === "missing workspace" ? [] : [workspace])),
      sessions: scenario === "session list failure"
        ? vi.fn().mockRejectedValue(new Error(message))
        : vi.fn().mockResolvedValue([{ id: "another-session", cwd: workspace.path, path: "/repo/another.jsonl", created: "now", modified: "now", messageCount: 0, firstMessage: "Not the requested session" } satisfies SessionInfo]),
    });

    await callAsyncAppMethod(app, "restoreRoute", false);

    expect(browser.url.href).toBe(destination);
    expect(browser.pushed).toEqual([]);
    expect(browser.replaced).toEqual([]);
    expect(appState(app).selectedSession).toBeUndefined();
    expect(callAppMethod(app, "visibleBrowserErrorsForCurrentRoute", appState(app))).toEqual([
      expect.objectContaining({ message: scenario.endsWith("failure") ? `Error: ${message}` : message }),
    ]);
    expect(callAppMethod(app, "sessionEmptyMessage")).toContain(message);
    if (appState(app).selectedWorkspace === undefined) await expectWorkspaceContentError(app, message);
    const english = callAppMethod(app, "sessionEmptyMessage");
    for (const language of ["en-XA", "ar-XB"]) {
      await localization.setPreferences({ language, formatLocale: "en" });
      const display = callAppMethod(app, "sessionEmptyMessage");
      if (scenario.endsWith("failure")) expect(display).toBe(english);
      else {
        expect(display).not.toBe(english);
        expect(display).toContain(scenario === "missing workspace" ? workspace.id : "requested-session");
      }
      expect(browser.url.href).toBe(destination);
    }
  });

  it.each([
    { source: "initial", archived: false },
    { source: "initial", archived: true },
    { source: "history", archived: false },
    { source: "history", archived: true },
    { source: "plugin", archived: false },
    { source: "plugin", archived: true },
  ])("reports a partial session ID as missing without selecting its full-ID match ($source, archived: $archived)", async ({ source, archived }) => {
    const exact = { ...runtimeRecoverySession(workspace), id: "conversation-full", archived };
    const baseUrl = "http://localhost/nested/pi/?project=project-1&workspace=workspace-1&view=chat&files.workspace.files--file=keep.ts";
    const partialUrl = `${baseUrl}&session=conversation#anchor`;
    const browser = installBrowserWindow(source === "initial" ? partialUrl : `${baseUrl}&session=${exact.id}#anchor`);
    const app = createDetachedApp();
    const sessions = await installRuntimeRecoveryBoundaries(app, () => Promise.resolve([workspace]), exact);
    setAppState(app, source === "initial" ? { ...initialAppState(), projects: [project] } : {
      ...initialAppState(), projects: [project], selectedProject: project, workspaces: [workspace], selectedWorkspace: workspace,
      sessions: [exact], selectedSession: exact, messages: [{ role: "assistant", parts: [{ type: "text", text: "Old transcript" }] }],
    });
    const selectSession = vi.spyOn(sessions, "selectSession");

    if (source === "plugin") {
      await createPluginRuntimeContext(app).navigate({ sessionId: "conversation" }, { mode: "patch" });
    } else {
      if (source === "history") browser.navigate(partialUrl);
      await callAsyncAppMethod(app, "restoreRoute", false);
    }

    expect(browser.url.searchParams.get("session")).toBe("conversation");
    expect(browser.url.searchParams.get("files.workspace.files--file")).toBe("keep.ts");
    expect(browser.url.pathname).toBe("/nested/pi/");
    expect(browser.url.hash).toBe("#anchor");
    expect(browser.replaced).toEqual([]);
    expect(appState(app).selectedSession).toBeUndefined();
    expect(appState(app).messages).toEqual([]);
    expect(selectSession).not.toHaveBeenCalled();
    expect(callAppMethod(app, "sessionEmptyMessage")).toBe("Session not found: conversation");
    expect(callAppMethod(app, "visibleBrowserErrorsForCurrentRoute", appState(app))).toEqual([
      expect.objectContaining({ message: "Session not found: conversation" }),
    ]);

    // A full ID still opens the intended active or archived conversation.
    await createPluginRuntimeContext(app).navigate({ sessionId: exact.id }, { mode: "patch" });
    expect(appState(app).selectedSession?.id).toBe(exact.id);
    expect(selectSession).toHaveBeenCalledOnce();
  });

  it("does not reuse retained notifications after leaving a missing session or requesting a different destination", async () => {
    installBrowserWindow("http://localhost/app?project=project-1&workspace=workspace-1&session=missing-session&view=chat");
    const app = createDetachedApp();
    setAppState(app, { ...initialAppState(), projects: [project] });
    await markPluginLoadingReady(app);
    const controller: unknown = Reflect.get(app, "workspaces");
    if (typeof controller !== "object" || controller === null) throw new Error("Missing workspace controller");
    Reflect.set(controller, "api", {
      workspaceResolution: workspaceResolutionLoader(vi.fn().mockResolvedValue([workspace])),
      sessions: vi.fn().mockResolvedValue([]),
    });
    await callAsyncAppMethod(app, "restoreRoute", false);
    expect(callAppMethod(app, "sessionEmptyMessage")).toBe("Session not found: missing-session");
    const retained = appState(app).browserErrors;

    window.history.pushState({}, "", "?project=project-1&workspace=workspace-1&view=chat");
    await callAsyncAppMethod(app, "restoreRoute", false);
    expect(appState(app).browserErrors).toEqual(retained);
    expect(callAppMethod(app, "sessionEmptyMessage")).toBe("Select or start a session.");
    expect(callAppMethod(app, "workspaceContentError")).toBe("");

    const scope = machineBrowserErrorScope("local");
    setAppState(app, { ...appState(app), browserErrors: {
      ...retained,
      [browserErrorScopeKey(scope)]: { scope, message: "Unrelated machine action failed" },
    } });
    window.history.pushState({}, "", "?project=project-1&workspace=workspace-1&tool=missing%3Apanel&view=workspace");
    await callAsyncAppMethod(app, "restoreRoute", false);
    await expectWorkspaceContentError(app, "Workspace panel unavailable: missing:panel");
    expect(callAppMethod(app, "sessionEmptyMessage")).toBe("Select or start a session.");

    window.history.pushState({}, "", "?project=removed-project&workspace=workspace-1&view=chat");
    await callAsyncAppMethod(app, "restoreRoute", false);
    expect(callAppMethod(app, "sessionEmptyMessage")).toBe("Project not found: removed-project");
    await expectWorkspaceContentError(app, "Project not found: removed-project");
  });

  it.each(["missing machine", "machine load failure", "project load failure"])("preserves the bootstrap destination for %s", async (scenario) => {
    const browser = installBrowserWindow(`http://localhost/app?${scenario === "project load failure" ? "" : "machine=removed-machine&"}project=project-1&workspace=workspace-1&session=requested-session&view=chat&files.workspace.files--file=keep.ts#anchor`);
    const destination = browser.url.href;
    const app = createDetachedApp();
    await markPluginLoadingReady(app);
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.endsWith("api/machines")) {
        if (scenario === "machine load failure") return Promise.reject(new Error("machines offline"));
        return Promise.resolve(new Response(JSON.stringify({ machines: [{ id: "local", name: "Local", kind: "local", createdAt: "now", updatedAt: "now" }] }), { headers: { "content-type": "application/json" } }));
      }
      return Promise.reject(new Error("backend offline"));
    }));
    Reflect.set(app, "withChatScrollTransition", async (action: () => Promise<void>) => { await action(); });
    Reflect.set(app, "refreshWorkspaceDeletionRuns", () => Promise.resolve());

    await callAsyncAppMethod(app, "loadProjectsAndRestoreRoute");

    expect(browser.url.href).toBe(destination);
    expect(browser.pushed).toEqual([]);
    expect(browser.replaced).toEqual([]);
    expect(appState(app).selectedProject).toBeUndefined();
    expect(callAppMethod(app, "visibleBrowserErrorsForCurrentRoute", appState(app))).toEqual(expect.arrayContaining([
      expect.objectContaining({ message: scenario === "project load failure" ? "Error: backend offline" : scenario === "machine load failure" ? "Error: machines offline" : "Machine not found: removed-machine" }),
    ]));
    const expectedError = scenario === "project load failure" ? "backend offline" : scenario === "machine load failure" ? "machines offline" : "Machine not found";
    await expectWorkspaceContentError(app, expectedError);
    expect(callAppMethod(app, "sessionEmptyMessage")).toContain(expectedError);
    if (scenario === "machine load failure") expect(appState(app).error).not.toContain("not found");
  });

  it.each([
    ["in a project", { status: 200, body: { sessionId: "s1", projectId: "project-1", workspaceId: "workspace-1" } }],
    ["unknown", { status: 404, body: { error: "Session not found" } }],
  ] as const)("expands a session-only link when the session is %s", async (scenario, location) => {
    const browser = installBrowserWindow("http://localhost/app?session=s1&view=chat");
    const app = createDetachedApp();
    await markPluginLoadingReady(app);
    const json = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.endsWith("api/machines")) return json({ machines: [{ id: "local", name: "Local", kind: "local", createdAt: "now", updatedAt: "now" }] });
      if (url.endsWith("api/machines/local/sessions/s1/location")) return json(location.body, location.status);
      if (url.endsWith("api/machines/local/projects")) return json([]);
      return Promise.reject(new Error(`unexpected request ${url}`));
    }));
    const restored: unknown[] = [];
    Reflect.set(app, "restoreRouteFor", (route: unknown) => { restored.push(route); return Promise.resolve(); });
    Reflect.set(app, "withChatScrollTransition", async (action: () => Promise<void>) => { await action(); });
    Reflect.set(app, "refreshWorkspaceDeletionRuns", () => Promise.resolve());

    await callAsyncAppMethod(app, "loadProjectsAndRestoreRoute");

    if (scenario === "unknown") {
      expect(browser.replaced).toEqual([]);
      expect(restored).toEqual([expect.objectContaining({ projectId: undefined, sessionId: "s1" })]);
      expect(callAppMethod(app, "sessionEmptyMessage")).toBe("Session s1 was not found in any open project.");
      return;
    }
    expect(browser.pushed).toEqual([]);
    expect(Object.fromEntries(browser.url.searchParams)).toEqual({ project: "project-1", workspace: "workspace-1", session: "s1", view: "chat" });
    expect(restored).toEqual([expect.objectContaining({ projectId: "project-1", workspaceId: "workspace-1", sessionId: "s1", view: "chat" })]);
  });

  it("keeps an unavailable machine route explicit instead of resolving it locally", async () => {
    const browser = installBrowserWindow("http://localhost/app?machine=removed-machine&project=project-1&workspace=workspace-1&view=chat");
    const app = createDetachedApp();
    setAppState(app, {
      ...initialAppState(),
      machines: [{ id: "local", name: "Local", kind: "local", createdAt: "now", updatedAt: "now" }],
      selectedMachine: { id: "local", name: "Local", kind: "local", createdAt: "now", updatedAt: "now" },
      projects: [project],
      selectedProject: project,
      workspaces: [workspace],
      selectedWorkspace: workspace,
      workspaceTool: "core:workspace.terminal",
      mainView: "chat",
    });

    await callAsyncAppMethod(app, "restoreRoute", false);

    expect(browser.url.searchParams.get("machine")).toBe("removed-machine");
    expect(appState(app).selectedProject).toBeUndefined();
    expect(appState(app).selectedWorkspace).toBeUndefined();
    const machineError = appState(app).browserErrors[browserErrorScopeKey(machineBrowserErrorScope("removed-machine"))];
    expect(machineError?.message).toContain("Machine not found");
    expect(callAppMethod(app, "visibleBrowserErrorsForCurrentRoute", appState(app))).toEqual(machineError === undefined ? [] : [machineError]);
  });

  it("does not let an older committed selection replace a newer URL destination", async () => {
    const projectA: Project = { id: "project-a", name: "Project A", path: "/a", createdAt: "now" };
    const projectB: Project = { id: "project-b", name: "Project B", path: "/b", createdAt: "now" };
    const app = createApp();
    setAppState(app, { ...initialAppState(), projects: [projectA, projectB], selectedProject: projectA });
    const restores: { resolve: () => void; apply: () => void }[] = [];
    if (!Reflect.set(app, "restoreRouteFor", (route: { projectId?: string }) => {
      const currentSeq: unknown = Reflect.get(app, "routeRestoreSeq");
      if (typeof currentSeq !== "number") throw new Error("PiWebApp route restore sequence was unavailable");
      const nextSeq = currentSeq + 1;
      if (!Reflect.set(app, "routeRestoreSeq", nextSeq)) throw new Error("Could not advance route restore sequence");
      const project = route.projectId === projectA.id ? projectA : projectB;
      return new Promise<void>((resolve) => {
        restores.push({
          resolve,
          apply: () => { setAppState(app, { ...appState(app), selectedProject: project }); },
        });
      });
    })) throw new Error("Could not stub committed route reconciliation");

    const first = callAsyncAppMethod(app, "selectProjectFromNavigation", projectA);
    const second = callAsyncAppMethod(app, "selectProjectFromNavigation", projectB);
    await vi.waitFor(() => { expect(restores).toHaveLength(2); });
    restores[0]?.apply();
    restores[0]?.resolve();
    await Promise.resolve();
    expect(new URL(window.location.href).searchParams.get("project")).toBe(projectB.id);
    restores[1]?.apply();
    restores[1]?.resolve();
    await Promise.all([first, second]);

    expect(new URL(window.location.href).searchParams.get("project")).toBe(projectB.id);
  });

  it.each([
    { phase: "workspaces", cancelSelection: false },
    { phase: "sessions", cancelSelection: false },
    { phase: "refresh", cancelSelection: false },
    { phase: "refresh", cancelSelection: true },
  ] as const)("fences pending $phase loading (new selection: $cancelSelection)", async ({ phase, cancelSelection }) => {
    const session: SessionInfo = { id: "session-1", cwd: workspace.path, path: "/repo/session-1", created: "now", modified: "now", messageCount: 0, firstMessage: "" };
    const browser = installBrowserWindow("http://localhost/app?project=project-1&workspace=workspace-1&session=session-1&view=chat");
    const app = createDetachedApp();
    await installTestTerminalComposition(app, "local");
    setAppState(app, { ...initialAppState(), projects: [project], workspaceTool: TERMINAL_PANEL_ID, mainView: "chat" });
    await markPluginLoadingReady(app);
    vi.spyOn(app, "requestUpdate").mockImplementation(() => undefined);
    if (!Reflect.set(app, "refreshWorkspaceDeletionRuns", () => Promise.resolve())) throw new Error("Could not stub deletion refresh");
    const gate = deferred<undefined>();
    let waiting = false;
    const waitAt = async (at: typeof phase) => {
      if (phase !== at) return;
      waiting = true;
      await gate.promise;
    };
    const workspaces: unknown = Reflect.get(app, "workspaces");
    if (typeof workspaces !== "object" || workspaces === null) throw new Error("Missing workspace controller");
    if (!Reflect.set(workspaces, "api", {
      workspaceResolution: workspaceResolutionLoader(async () => { await waitAt("workspaces"); return [workspace]; }),
      sessions: async () => { await waitAt("sessions"); return [session]; },
    })) throw new Error("Could not stub workspace API");
    const sessions: unknown = Reflect.get(app, "sessions");
    if (!(sessions instanceof SessionController)) throw new Error("Missing session controller");
    let handler: ((event: SessionUiEvent) => void) | undefined;
    const setHandler = vi.fn<SessionEventSocket["setHandler"]>((onEvent) => { handler = onEvent; });
    const socket: SessionEventSocket = {
      connect: (_session, onEvent) => { handler = onEvent; },
      setHandler,
      reconnect: () => undefined,
      close: () => { handler = undefined; },
    };
    const status = { sessionId: session.id, isStreaming: false, isCompacting: false, isBashRunning: false, pendingMessageCount: 0, queuedMessages: [], tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }, cost: 0 };
    if (!Reflect.set(sessions, "socket", socket)
      || !Reflect.set(sessions, "notifications", undefined)
      || !Reflect.set(sessions, "api", {
        transcriptSnapshot: async () => {
          await waitAt("refresh");
          return { page: { messages: [], start: 0, total: 0 }, status, seq: 0, partial: null };
        },
        thinkingLevels: () => Promise.resolve({ levels: [] }),
      })) throw new Error("Could not stub session boundaries");
    const restoring = callAsyncAppMethod(app, "restoreRouteFor", {
      projectId: project.id, workspaceId: workspace.id, sessionId: session.id, view: "chat",
    }, false, {});
    let joining: Promise<void> | undefined;
    if (phase === "refresh") {
      await vi.waitFor(() => { expect(sessions.isChatLoadDeferred).toBe(true); });
      joining = sessions.loadSelectedSession();
    }
    await vi.waitFor(() => { expect(waiting).toBe(true); });
    const bufferedEvent: SessionUiEvent = { type: "status.update", status: { ...status, cost: 2 } };
    if (phase === "refresh") {
      handler?.(bufferedEvent);
      // An identical restore can reuse a selected session whose join is still
      // pending; it must not retire that join without starting a replacement.
      await callAsyncAppMethod(app, "restoreRouteFor", {
        projectId: "project-1", workspaceId: "workspace-1", sessionId: session.id, view: "chat",
      }, false, {});
    }
    // Publish a surface-only destination while the hierarchy is still partial.
    // Keep every selection field unchanged so this tests selection freshness,
    // rather than a separate navigation intent derived from partial UI state.
    browser.navigate(`${browser.url.href}&tool=${encodeURIComponent(TERMINAL_PANEL_ID)}`.replace("view=chat", "view=workspace"));
    callAppMethod(app, "retireRouteRestoreForSynchronousNavigation");
    setAppState(app, { ...appState(app), mainView: "workspace", workspaceTool: TERMINAL_PANEL_ID });
    if (cancelSelection) browser.navigate(browser.url.href.replace("session=session-1", "session=session-2"));
    const destination = browser.url.href;
    gate.resolve(undefined);
    await Promise.all([restoring, joining]);
    if (phase !== "refresh") await sessions.loadSelectedSession();

    if (cancelSelection) {
      expect(setHandler).not.toHaveBeenCalled();
      expect(handler).toBeUndefined();
      expect(appState(app).status).toBeUndefined();
      expect(browser.url.href).toBe(destination);
      sessions.dispose();
      return;
    }
    expect(appState(app).workspaces).toEqual([workspace]);
    expect(appState(app).sessions).toEqual([session]);
    expect(appState(app).selectedSession?.id).toBe(session.id);
    expect(appState(app).mainView).toBe("workspace");
    expect(browser.url.href).toBe(destination);
    // The shared join keeps its original socket handler rather than swapping
    // handlers after the fetch; buffered and subsequent events still reach it.
    expect(handler).toBeTypeOf("function");
    sessions.flushPendingUpdates();
    expect(appState(app).status?.cost).toBe(phase === "refresh" ? 2 : 0);
    const liveEvent: SessionUiEvent = { type: "status.update", status: { ...status, cost: 1 } };
    handler?.(liveEvent);
    sessions.flushPendingUpdates();
    expect(appState(app).status?.cost).toBe(1);
    sessions.dispose();
  });

  it.each(["project", "workspace", "current URL"] as const)("keeps the deferred chat join alive when %s navigation publishes its resolved selection", async (destination) => {
    const browser = installBrowserWindow(`http://localhost/app?project=${destination === "current URL" ? project.id : "previous"}&tool=test%3Aworkspace.panel&view=chat`);
    const app = createDetachedApp();
    const session = runtimeRecoverySession(workspace);
    const sessions = await installRuntimeRecoveryBoundaries(app, () => Promise.resolve([workspace]), session);
    const panelRefresh = deferred<undefined>();
    const refreshPanel = vi.fn(() => panelRefresh.promise);
    await appPluginRegistry(app).register({ id: "test", plugin: pluginWithPanel("Delayed panel", refreshPanel) });
    setAppState(app, { ...initialAppState(), projects: [project], mainView: "chat", workspaceTool: "test:workspace.panel" });

    // Keep the production SessionSocket lifecycle; only the browser transport is fake.
    class Transport {
      static readonly CONNECTING = 0;
      static readonly instances: Transport[] = [];
      readyState = 0;
      onopen: (() => void) | null = null;
      onmessage: ((event: { data: string }) => void) | null = null;
      onerror: (() => void) | null = null;
      onclose: (() => void) | null = null;
      close = vi.fn(() => { this.readyState = 3; });
      constructor() { Transport.instances.push(this); }
    }
    vi.stubGlobal("WebSocket", Transport);
    Reflect.set(sessions, "socket", new SessionSocket());
    const pendingSnapshot = deferred<Awaited<ReturnType<typeof defaultApi.transcriptSnapshot>>>();
    const snapshot: Awaited<ReturnType<typeof defaultApi.transcriptSnapshot>> = {
      page: { messages: [{ role: "assistant", content: [{ type: "text", text: "Final reply" }] }], start: 0, total: 1 },
      status: { sessionId: session.id, isStreaming: false, isCompacting: false, isBashRunning: false,
        pendingMessageCount: 0, queuedMessages: [], tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }, cost: 0 },
      seq: 1, partial: null,
    };
    const transcriptSnapshot = vi.fn<typeof defaultApi.transcriptSnapshot>()
      .mockReturnValueOnce(pendingSnapshot.promise).mockResolvedValue(snapshot);
    const thinkingLevels = vi.fn().mockResolvedValue({ levels: [] });
    Reflect.set(sessions, "api", { transcriptSnapshot, thinkingLevels });

    const navigating = destination === "current URL"
      ? callAsyncAppMethod(app, "restoreRoute", true)
      : destination === "project"
        ? callAsyncAppMethod(app, "navigateToProjectFromController", project)
        : callAsyncAppMethod(app, "navigateToWorkspaceFromController", workspace);
    await vi.waitFor(() => { expect(refreshPanel).toHaveBeenCalled(); });
    expect(sessions.isChatLoadDeferred).toBe(true);
    expect(browser.url.searchParams.get("session")).toBeNull();
    // Drive the shell's deferred reveal while panel I/O still delays URL completion.
    const joining = sessions.loadSelectedSession();
    await vi.waitFor(() => { expect(transcriptSnapshot).toHaveBeenCalledOnce(); });
    panelRefresh.resolve(undefined);
    await navigating;
    expect(browser.url.searchParams.get("workspace")).toBe(workspace.id);
    expect(browser.url.searchParams.get("session")).toBe(session.id);
    pendingSnapshot.resolve(snapshot);
    await joining;

    expect(appState(app).messages).toMatchObject([{ parts: [{ type: "text", text: "Final reply" }] }]);
    expect(thinkingLevels).toHaveBeenCalledOnce();
    expect(Transport.instances).toHaveLength(1);
    const transport = Transport.instances[0];
    if (transport === undefined) throw new Error("Session transport unavailable");
    transport.readyState = 1;
    transport.onopen?.();
    await vi.waitFor(() => { expect(appState(app).conversationSync).toBe("checked"); });
    expect(transcriptSnapshot).toHaveBeenCalledTimes(2);
    expect(transport.close).not.toHaveBeenCalled();
    transport.onmessage?.({ data: JSON.stringify({ type: "status.update", seq: 2, status: { ...snapshot.status, cost: 42 } }) });
    await vi.waitFor(() => {
      sessions.flushPendingUpdates();
      expect(appState(app).status?.cost).toBe(42);
    });
  });

  it("recovers an abandoned selection only after its navigation settles and still targets that selection", async () => {
    const session = runtimeRecoverySession(workspace);
    const selectedUrl = `http://localhost/app?project=${project.id}&workspace=${workspace.id}&session=${session.id}&tool=test%3Aworkspace.panel&view=chat`;
    const browser = installBrowserWindow(selectedUrl);
    const app = createDetachedApp();
    const sessions = await installRuntimeRecoveryBoundaries(app, () => Promise.resolve([workspace]), session);
    const panelRefresh = deferred<undefined>();
    const refreshPanel = vi.fn(() => panelRefresh.promise);
    await appPluginRegistry(app).register({ id: "test", plugin: pluginWithPanel("Delayed panel", refreshPanel) });
    setAppState(app, { ...initialAppState(), projects: [project], selectedProject: project, selectedWorkspace: workspace,
      selectedSession: session, sessions: [session], mainView: "chat", workspaceTool: "test:workspace.panel" });
    const connect = vi.fn<SessionEventSocket["connect"]>();
    const socket: SessionEventSocket = { connect, close: () => undefined, reconnect: () => undefined, setHandler: () => undefined };
    Reflect.set(sessions, "socket", socket);

    const restoring = callAsyncAppMethod(app, "restoreRoute", false);
    await vi.waitFor(() => { expect(refreshPanel).toHaveBeenCalled(); });
    await sessions.resumeSelectedSession();
    expect(connect).not.toHaveBeenCalled();
    panelRefresh.resolve(undefined);
    await restoring;

    // The browser may have published its next destination before restoration starts.
    for (const [field, value] of [["machine", "remote"], ["project", "other-project"], ["workspace", "other-workspace"], ["session", "other-session"]] as const) {
      const next = new URL(selectedUrl);
      next.searchParams.set(field, value);
      browser.navigate(next.href);
      await sessions.resumeSelectedSession();
      expect(connect).not.toHaveBeenCalled();
    }

    // Plugin destinations may leave the resolved IDs implicit even after settling.
    browser.navigate(`http://localhost/app?project=${project.id}&view=chat`);
    await sessions.resumeSelectedSession();
    expect(connect).toHaveBeenCalledOnce();
    expect(connect.mock.calls[0]?.[0]).toEqual(session);
  });

  it.each([
    { transition: "clear", initialId: "conversation-full", nextId: null, needsNewJoin: true, delayedRestore: false, validDestination: true },
    { transition: "set explicit ID", initialId: undefined, nextId: "conversation-full", needsNewJoin: true, delayedRestore: false, validDestination: true },
    { transition: "surface only", initialId: "conversation-full", nextId: "conversation-full", needsNewJoin: false, delayedRestore: false, validDestination: true },
    { transition: "clear before restoration starts", initialId: "conversation-full", nextId: null, needsNewJoin: true, delayedRestore: true, validDestination: true },
    { transition: "reject partial ID", initialId: "conversation-full", nextId: "conversation", needsNewJoin: false, delayedRestore: false, validDestination: false },
  ])("resolves a $transition URL patch during chat loading", async ({ initialId, nextId, needsNewJoin, delayedRestore, validDestination }) => {
    const browser = installBrowserWindow(`http://localhost/app?project=project-1&workspace=workspace-1${initialId === undefined ? "" : `&session=${initialId}`}&view=chat`);
    const app = createDetachedApp();
    const session: SessionInfo = { ...runtimeRecoverySession(workspace), id: "conversation-full" };
    const sessions = await installRuntimeRecoveryBoundaries(app, () => Promise.resolve([workspace]), session);
    setAppState(app, { ...initialAppState(), projects: [project] });
    const workspaces: unknown = Reflect.get(app, "workspaces");
    if (!(workspaces instanceof WorkspaceController)) throw new Error("Workspace controller unavailable");
    const selectWorkspace = vi.spyOn(workspaces, "selectWorkspace");
    const firstSnapshot = deferred<Awaited<ReturnType<typeof defaultApi.transcriptSnapshot>>>();
    const status = { sessionId: session.id, isStreaming: false, isCompacting: false, isBashRunning: false,
      pendingMessageCount: 0, queuedMessages: [], tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }, cost: 0 };
    const snapshot = (text: string, seq: number): Awaited<ReturnType<typeof defaultApi.transcriptSnapshot>> => ({
      page: { messages: [{ role: "assistant", content: [{ type: "text", text }] }], start: 0, total: 1 },
      status, seq, partial: null,
    });
    const transcriptSnapshot = vi.fn<typeof defaultApi.transcriptSnapshot>()
      .mockReturnValueOnce(firstSnapshot.promise)
      .mockResolvedValue(snapshot("Replacement transcript", 2));
    const api: unknown = Reflect.get(sessions, "api");
    if (typeof api !== "object" || api === null) throw new Error("Session API unavailable");
    Reflect.set(api, "transcriptSnapshot", transcriptSnapshot);
    let handler: ((event: SessionUiEvent) => void) | undefined;
    const connect = vi.fn<SessionEventSocket["connect"]>((_session, onEvent) => { handler = onEvent; });
    const close = vi.fn(() => { handler = undefined; });
    const socket: SessionEventSocket = { connect, close, reconnect: () => undefined, setHandler: (onEvent) => { handler = onEvent; } };
    Reflect.set(sessions, "socket", socket);
    const restoring = callAsyncAppMethod(app, "restoreRoute", false);
    await vi.waitFor(() => { expect(sessions.isChatLoadDeferred).toBe(true); });
    const joining = sessions.loadSelectedSession();
    await vi.waitFor(() => { expect(transcriptSnapshot).toHaveBeenCalledOnce(); });
    expect(appState(app).selectedSession?.id).toBe(session.id);

    if (delayedRestore) {
      // A browser destination can retire the load before its restoration starts.
      // The selected row must still be marked non-reusable after that load exits.
      const destination = new URL(browser.url);
      destination.searchParams.delete("session");
      destination.searchParams.set("view", "workspace");
      browser.navigate(destination.href);
      firstSnapshot.resolve(snapshot("Initial transcript", 1));
      await Promise.all([restoring, joining]);
      await callAsyncAppMethod(app, "restoreRoute", false);
      await sessions.loadSelectedSession();
    } else {
      const patching = createPluginRuntimeContext(app).navigate({ sessionId: nextId, view: "workspace" }, { mode: "patch" });
      // Both joins, if needed, share the pending read's refresh coordinator. Release
      // the old response before awaiting navigation; a fresh read must replace it.
      firstSnapshot.resolve(snapshot("Initial transcript", 1));
      await Promise.all([restoring, joining, patching]);
      await sessions.loadSelectedSession();
      expect(selectWorkspace).toHaveBeenCalledTimes(validDestination ? 1 : 2);
    }

    expect(browser.url.searchParams.get("session")).toBe(nextId);
    if (!validDestination) {
      expect(appState(app).selectedSession).toBeUndefined();
      expect(appState(app).messages).toEqual([]);
      expect(callAppMethod(app, "sessionEmptyMessage")).toBe(`Session not found: ${String(nextId)}`);
      expect(transcriptSnapshot).toHaveBeenCalledOnce();
      expect(connect).toHaveBeenCalledOnce();
      expect(handler).toBeUndefined();
      return;
    }
    expect(appState(app).selectedSession?.id).toBe(session.id);
    expect(appState(app).messages).toMatchObject([{ role: "assistant", parts: [{ type: "text", text: needsNewJoin ? "Replacement transcript" : "Initial transcript" }] }]);
    expect(transcriptSnapshot).toHaveBeenCalledTimes(needsNewJoin ? 2 : 1);
    expect(connect).toHaveBeenCalledTimes(needsNewJoin ? 2 : 1);
    expect(handler).toBeTypeOf("function");
    // A retired join must not close the replacement connection when it settles.
    const closesAfterNavigation = close.mock.calls.length;
    handler?.({ type: "status.update", seq: 3, status: { ...status, cost: 3 } });
    sessions.flushPendingUpdates();
    expect(appState(app).status?.cost).toBe(3);
    expect(close).toHaveBeenCalledTimes(closesAfterNavigation);

    // Once loaded, explicitly naming the same conversation can reuse its join.
    await createPluginRuntimeContext(app).navigate({ sessionId: session.id }, { mode: "patch" });
    expect(transcriptSnapshot).toHaveBeenCalledTimes(needsNewJoin ? 2 : 1);
    expect(connect).toHaveBeenCalledTimes(needsNewJoin ? 2 : 1);
  });

  it("does not let an older route restore apply its workspace response after a newer route request", async () => {
    const firstProject: Project = { id: "project-first", name: "First", path: "/first", createdAt: "now" };
    const secondProject: Project = { id: "project-second", name: "Second", path: "/second", createdAt: "now" };
    const firstWorkspace: Workspace = { id: "workspace-first", projectId: firstProject.id, path: "/first", label: "First", isMain: true, effectiveConfig: {} };
    const secondWorkspace: Workspace = { id: "workspace-second", projectId: secondProject.id, path: "/second", label: "Second", isMain: true, effectiveConfig: {} };
    const browser = installBrowserWindow(`http://localhost/app?project=${firstProject.id}&workspace=${firstWorkspace.id}&view=chat`);
    const app = createDetachedApp();
    setAppState(app, {
      ...initialAppState(),
      projects: [firstProject, secondProject],
    });
    await markPluginLoadingReady(app);
    if (!Reflect.set(app, "refreshWorkspaceDeletionRuns", () => Promise.resolve())) throw new Error("Could not stub workspace deletion refresh");

    const pending = new Map<string, (workspaces: Workspace[]) => void>();
    const loadWorkspaces = vi.fn<(projectId: string, machineId?: string) => Promise<Workspace[]>>((projectId) => new Promise<Workspace[]>((resolve) => {
      pending.set(projectId, resolve);
    }));
    const loadSessions = vi.fn<(path: string, machineId?: string) => Promise<SessionInfo[]>>().mockResolvedValue([]);
    const controller: unknown = Reflect.get(app, "workspaces");
    if (typeof controller !== "object" || controller === null) throw new Error("PiWebApp workspace controller was unavailable");
    if (!Reflect.set(controller, "api", { workspaceResolution: workspaceResolutionLoader(loadWorkspaces), sessions: loadSessions })) throw new Error("Could not stub workspace APIs");

    const firstRestore = callAsyncAppMethod(app, "restoreRouteFor", {
      machineId: undefined,
      projectId: firstProject.id,
      workspaceId: firstWorkspace.id,
      sessionId: undefined,
      tool: undefined,
      view: "chat",
    }, false, { });
    await vi.waitFor(() => { expect(pending.has(firstProject.id)).toBe(true); });

    browser.navigate(`http://localhost/app?project=${secondProject.id}&workspace=${secondWorkspace.id}&view=chat`);
    const secondRestore = callAsyncAppMethod(app, "restoreRouteFor", {
      machineId: undefined,
      projectId: secondProject.id,
      workspaceId: secondWorkspace.id,
      sessionId: undefined,
      tool: undefined,
      view: "chat",
    }, false, { });
    await vi.waitFor(() => { expect(pending.has(secondProject.id)).toBe(true); });

    pending.get(secondProject.id)?.([secondWorkspace]);
    await vi.waitFor(() => { expect(appState(app).selectedWorkspace?.id).toBe(secondWorkspace.id); });
    pending.get(firstProject.id)?.([firstWorkspace]);
    await Promise.all([firstRestore, secondRestore]);

    expect(appState(app).selectedProject?.id).toBe(secondProject.id);
    expect(appState(app).selectedWorkspace?.id).toBe(secondWorkspace.id);
    expect(browser.url.searchParams.get("project")).toBe(secondProject.id);
    expect(browser.url.searchParams.get("workspace")).toBe(secondWorkspace.id);
  });

  it.each(["workspaces", "sessions"] as const)("keeps the newer identical-route restore's %s response", async (phase) => {
    const project: Project = { id: "project", name: "Project", path: "/repo", createdAt: "now" };
    const workspace: Workspace = { id: "workspace", projectId: project.id, path: "/repo", label: "Current", isMain: true, effectiveConfig: {} };
    const browser = installBrowserWindow(`http://localhost/app?project=${project.id}&workspace=${workspace.id}&session=missing&view=chat`);
    const app = createDetachedApp();
    setAppState(app, { ...initialAppState(), projects: [project] });
    await markPluginLoadingReady(app);
    if (!Reflect.set(app, "refreshWorkspaceDeletionRuns", () => Promise.resolve())) throw new Error("Could not stub workspace deletion refresh");
    const oldWorkspaces = deferred<Workspace[]>();
    const newWorkspaces = deferred<Workspace[]>();
    const oldSessions = deferred<SessionInfo[]>();
    const newSessions = deferred<SessionInfo[]>();
    const loadWorkspaces = phase === "workspaces"
      ? vi.fn().mockReturnValueOnce(oldWorkspaces.promise).mockReturnValueOnce(newWorkspaces.promise)
      : vi.fn().mockResolvedValue([workspace]);
    const loadSessions = phase === "sessions"
      ? vi.fn().mockReturnValueOnce(oldSessions.promise).mockReturnValueOnce(newSessions.promise)
      : vi.fn().mockResolvedValue([]);
    const controller: unknown = Reflect.get(app, "workspaces");
    if (typeof controller !== "object" || controller === null) throw new Error("Workspace controller unavailable");
    if (!Reflect.set(controller, "api", { workspaceResolution: workspaceResolutionLoader(loadWorkspaces), sessions: loadSessions })) throw new Error("Could not stub workspace APIs");
    const route = { projectId: project.id, workspaceId: workspace.id, sessionId: "missing", view: "chat" };
    const first = callAsyncAppMethod(app, "restoreRouteFor", route, false, {}, undefined, "deferred");
    const pendingLoad = phase === "workspaces" ? loadWorkspaces : loadSessions;
    await vi.waitFor(() => { expect(pendingLoad).toHaveBeenCalledTimes(1); });
    const second = callAsyncAppMethod(app, "restoreRouteFor", route, false, {}, undefined, "deferred");
    await vi.waitFor(() => { expect(pendingLoad).toHaveBeenCalledTimes(2); });
    newWorkspaces.resolve([workspace]);
    newSessions.resolve([]);
    await second;
    const destination = browser.url.href;
    oldWorkspaces.resolve([{ ...workspace, label: "Obsolete" }]);
    // An empty newer listing must not be replaced by a stale listing. The explicit
    // missing session target avoids opening a session as a side effect of this test.
    oldSessions.resolve([{ id: "obsolete", cwd: workspace.path, path: "/repo/obsolete", created: "now", modified: "now", messageCount: 0, firstMessage: "" }]);
    await first;
    expect(appState(app).workspaces).toEqual([workspace]);
    expect(appState(app).selectedWorkspace).toEqual(workspace);
    expect(appState(app).sessions).toEqual([]);
    expect(browser.url.href).toBe(destination);
  });

  it("does not hand a stale bootstrap route to reconciliation after project loading", async () => {
    const firstProject: Project = { id: "project-first", name: "First", path: "/first", createdAt: "now" };
    const secondProject: Project = { id: "project-second", name: "Second", path: "/second", createdAt: "now" };
    const localMachine: Machine = { id: "local", name: "Local", kind: "local", createdAt: "now", updatedAt: "now" };
    const browser = installBrowserWindow(`http://localhost/app?project=${firstProject.id}&workspace=workspace-first&view=chat`);
    const app = createDetachedApp();
    setAppState(app, { ...initialAppState(), machines: [localMachine], selectedMachine: localMachine });

    const machines: unknown = Reflect.get(app, "machines");
    if (typeof machines !== "object" || machines === null) throw new Error("PiWebApp machine controller was unavailable");
    if (!Reflect.set(machines, "loadMachines", () => Promise.resolve(true))) throw new Error("Could not stub initial machine loading");

    const projects: unknown = Reflect.get(app, "projects");
    if (typeof projects !== "object" || projects === null) throw new Error("PiWebApp project controller was unavailable");
    const projectLoad = deferred<undefined>();
    let projectLoadStarted = false;
    if (!Reflect.set(projects, "loadProjects", async () => {
      projectLoadStarted = true;
      await projectLoad.promise;
      setAppState(app, { ...appState(app), projects: [firstProject, secondProject], error: "" });
    })) throw new Error("Could not stub project loading");

    const restoredRoutes: { projectId?: string; workspaceId?: string }[] = [];
    if (!Reflect.set(app, "restoreRouteFor", (route: { projectId?: string; workspaceId?: string }) => {
      restoredRoutes.push(route);
      const selectedProject = route.projectId === secondProject.id ? secondProject : firstProject;
      setAppState(app, { ...appState(app), selectedProject });
      return Promise.resolve();
    })) throw new Error("Could not stub bootstrap route reconciliation");
    if (!Reflect.set(app, "withChatScrollTransition", async (action: () => Promise<void>) => { await action(); })) {
      throw new Error("Could not stub bootstrap scroll transition");
    }
    if (!Reflect.set(app, "refreshWorkspaceDeletionRuns", () => Promise.resolve())) {
      throw new Error("Could not stub workspace deletion refresh");
    }

    const loading = callAsyncAppMethod(app, "loadProjectsAndRestoreRoute");
    await vi.waitFor(() => { expect(projectLoadStarted).toBe(true); });
    browser.navigate(`http://localhost/app?project=${secondProject.id}&workspace=workspace-second&view=chat`);
    projectLoad.resolve(undefined);
    await loading;

    expect(restoredRoutes).toHaveLength(1);
    expect(restoredRoutes[0]).toMatchObject({ projectId: secondProject.id, workspaceId: "workspace-second" });
    expect(appState(app).selectedProject?.id).toBe(secondProject.id);
    expect(browser.url.searchParams.get("project")).toBe(secondProject.id);
  });

  it("keeps a newer terminal query when route restore finishes after session reconciliation", async () => {
    const restoredSession: SessionInfo = { id: "session-1", cwd: workspace.path, path: "/repo/.sessions/session-1", created: "now", modified: "now", messageCount: 0, firstMessage: "" };
    const browser = installBrowserWindow("http://localhost/app?project=project-1&workspace=workspace-1&session=session-1&view=chat&pi-web.terminal.workspace.terminal--terminal=terminal-old");
    const app = createDetachedApp();
    setAppState(app, {
      ...initialAppState(),
      projects: [project],
      workspaceTool: TERMINAL_PANEL_ID,
      mainView: "chat",
    });
    await markPluginLoadingReady(app);
    if (!Reflect.set(app, "refreshWorkspaceDeletionRuns", () => Promise.resolve())) throw new Error("Could not stub workspace deletion refresh");

    const workspaces: unknown = Reflect.get(app, "workspaces");
    if (typeof workspaces !== "object" || workspaces === null) throw new Error("PiWebApp workspace controller was unavailable");
    if (!Reflect.set(workspaces, "api", {
      workspaceResolution: workspaceResolutionLoader(vi.fn().mockResolvedValue([workspace])),
      sessions: vi.fn().mockResolvedValue([restoredSession]),
    })) throw new Error("Could not stub workspace APIs");

    const sessionReconciliation = deferred<undefined>();
    let sessionReconciliationStarted = false;
    const sessions: unknown = Reflect.get(app, "sessions");
    if (!(sessions instanceof SessionController)) throw new Error("PiWebApp session controller was unavailable");
    if (!Reflect.set(sessions, "selectSession", () => {
      sessionReconciliationStarted = true;
      return sessionReconciliation.promise;
    })) throw new Error("Could not stub session reconciliation");

    const restoring = callAsyncAppMethod(app, "restoreRouteFor", {
      machineId: undefined,
      projectId: project.id,
      workspaceId: workspace.id,
      sessionId: restoredSession.id,
      tool: undefined,
      view: "chat",
    }, false, { contributionQuery: { "pi-web.terminal.workspace.terminal--terminal": "terminal-old" } });
    await vi.waitFor(() => {
      expect(appState(app).selectedWorkspace?.id).toBe(workspace.id);
      expect(sessionReconciliationStarted).toBe(true);
    });

    browser.navigate("http://localhost/app?project=project-1&workspace=workspace-1&session=session-1&view=chat&pi-web.terminal.workspace.terminal--terminal=terminal-new");
    const writesAfterTerminalSelection = browser.replaced.length;

    sessionReconciliation.resolve(undefined);
    await restoring;

    expect(browser.replaced).toHaveLength(writesAfterTerminalSelection);
    expect(browser.url.searchParams.get("pi-web.terminal.workspace.terminal--terminal")).toBe("terminal-new");
  });

  it("invalidates only the URL fields in a navigation freshness scope", () => {
    const browser = installBrowserWindow("http://localhost/app?project=project-1&workspace=workspace-1&view=chat");
    const app = createDetachedApp();
    const selectionOperation = beginNavigationOperation(app, ["project", "workspace", "session"]);
    expect(selectionOperation.isCurrent()).toBe(true);

    browser.navigate("http://localhost/app?project=project-1&workspace=workspace-1&tool=core%3Aworkspace.terminal&view=workspace");
    expect(selectionOperation.isCurrent()).toBe(true);

    browser.navigate("http://localhost/app?project=project-2&workspace=workspace-2&tool=core%3Aworkspace.terminal&view=workspace");
    expect(selectionOperation.isCurrent()).toBe(false);
  });

  it("does not revive retired selection work when navigation away and back finishes resolving IDs", () => {
    const browser = installBrowserWindow("http://localhost/app?project=project-1&view=chat");
    const app = createDetachedApp();
    const selectionOperation = beginNavigationOperation(app, ["machine", "project", "workspace", "session"]);
    browser.navigate("http://localhost/app?project=project-2&view=chat");
    expect(selectionOperation.isCurrent()).toBe(false);
    browser.navigate("http://localhost/app?project=project-1&view=chat");
    setAppState(app, { ...initialAppState(), selectedProject: project, selectedWorkspace: workspace, selectedSession: runtimeRecoverySession(workspace) });

    callAppMethod(app, "replaceNavigationUrl");

    expect(browser.url.searchParams.get("session")).toBe("session-next");
    expect(selectionOperation.isCurrent()).toBe(false);
  });

  it("retires an in-flight route restore when a synchronous view action publishes a newer destination", () => {
    const browser = installBrowserWindow("http://localhost/app?project=project-1&workspace=workspace-1&tool=core%3Aworkspace.terminal&view=workspace");
    const app = createDetachedApp();
    setAppState(app, {
      ...initialAppState(),
      selectedProject: project,
      selectedWorkspace: workspace,
      workspaces: [workspace],
      workspaceTool: "core:workspace.terminal",
      mainView: "workspace",
    });
    const routeOperation = beginNavigationOperation(app, ["machine", "project", "workspace", "session", "tool", "view"]);

    callAppMethod(app, "selectMainView", "chat");

    expect(routeOperation.isCurrent()).toBe(false);
    expect(browser.url.searchParams.get("view")).toBe("chat");
  });

  it.each([false, true])("replaces the selected creation without losing its surface (return via Back: %s)", async (returnViaBack) => {
    const browser = installBrowserWindow("http://localhost/app?project=project-1&workspace=workspace-1&view=chat");
    const app = createDetachedApp();
    const session = runtimeRecoverySession(workspace);
    setAppState(app, { ...initialAppState(), projects: [project], selectedProject: project, selectedWorkspace: workspace, workspaces: [workspace], mainView: "chat" });
    const sessions = await installRuntimeRecoveryBoundaries(app, () => Promise.resolve([workspace]), session);
    const started = deferredValue<SessionInfo>();
    const api: unknown = Reflect.get(sessions, "api");
    if (typeof api !== "object" || api === null) throw new Error("Missing session API");
    Reflect.set(api, "startSession", () => started.promise);

    const starting = sessions.startSession();
    const token = browser.url.searchParams.get("session");
    expect(token).toMatch(/^creating:[0-9a-f]{32}$/);
    expect(appState(app).selectedSession?.id).toBe(token);
    const pushes = browser.pushed.length;
    const creatingUrl = browser.url.href;
    if (returnViaBack) {
      browser.navigate("http://localhost/app?project=project-1&workspace=workspace-1&view=chat");
      await callAsyncAppMethod(app, "restoreRoute", false);
      browser.navigate(creatingUrl);
      await callAsyncAppMethod(app, "restoreRoute", false);
      expect(appState(app).selectedSession?.id).toBe(token);
    }
    const surfaceUrl = new URL(browser.url.href);
    surfaceUrl.searchParams.set("tool", TERMINAL_PANEL_ID);
    surfaceUrl.searchParams.set("view", "workspace");
    surfaceUrl.searchParams.set("pi-web.terminal.workspace.terminal--terminal", "new-terminal");
    browser.navigate(surfaceUrl.href);
    // Leave rendered tool/view state behind the URL, as during an in-flight restore.
    started.resolve(session);
    await starting;

    expect(browser.url.searchParams.get("session")).toBe(session.id);
    expect(browser.url.searchParams.get("tool")).toBe(TERMINAL_PANEL_ID);
    expect(browser.url.searchParams.get("view")).toBe("workspace");
    expect(browser.url.searchParams.get("pi-web.terminal.workspace.terminal--terminal")).toBe("new-terminal");
    expect(browser.pushed).toHaveLength(pushes);
    expect(appState(app).selectedSession?.id).toBe(session.id);
    expect(Object.values(appState(app).browserErrors)).toEqual([]);
  });

  it.each([
    "session=creating:other-token",
    "session=creating:token-prefix",
    "session=another-session",
    "machine=remote&session=creating:token",
    "workspace=another-workspace&session=creating:token",
    "project=another-project&session=creating:token",
    "view=chat",
  ])("does not hand off a creation after navigating away: %s", async (selection) => {
    const url = new URL("http://localhost/app?project=project-1&workspace=workspace-1");
    for (const [key, value] of new URLSearchParams(selection)) url.searchParams.set(key, value);
    const browser = installBrowserWindow(url.href);
    const app = createDetachedApp();
    const before = browser.url.href;
    const result = await callAppMethod(app, "commitAndRestoreNavigation", {
      machineId: "local", projectId: project.id, workspaceId: workspace.id, sessionId: "completed", surface: {},
    }, { creationHandoff: true, expected: { machineId: "local", projectId: project.id, workspaceId: workspace.id, sessionId: "creating:token" } });
    expect(result).toBe(false);
    expect(browser.url.href).toBe(before);
    expect(browser.pushed).toEqual([]);
    expect(browser.replaced).toEqual([]);
  });

  it("preserves an unresolved creation link without starting or joining a session", async () => {
    const browser = installBrowserWindow("http://localhost/app?project=project-1&workspace=workspace-1&session=creating:expired&view=chat");
    const app = createDetachedApp();
    setAppState(app, { ...initialAppState(), projects: [project] });
    const sessions = await installRuntimeRecoveryBoundaries(app, () => Promise.resolve([workspace]), runtimeRecoverySession(workspace));
    const select = vi.spyOn(sessions, "selectSession");
    const start = vi.spyOn(sessions, "beginSessionStart");
    await callAsyncAppMethod(app, "restoreRoute", false);
    expect(appState(app).selectedWorkspace?.id).toBe(workspace.id);
    expect(appState(app).selectedSession).toBeUndefined();
    expect(browser.url.searchParams.get("session")).toBe("creating:expired");
    expect(browser.replaced).toEqual([]);
    expect(browser.pushed).toEqual([]);
    expect(start).not.toHaveBeenCalled();
    expect(select).not.toHaveBeenCalled();
  });

  it("supplies detached unselected row contexts through the navigation panel and preserves their machine target", async () => {
    installBrowserWindow("http://localhost/app?machine=remote-1&project=project-1&workspace=workspace-1");
    const app = createDetachedApp();
    await markPluginLoadingReady(app, [remoteMachine.id]);
    const row = { ...runtimeRecoverySession(workspace), id: "workflow-row", metadata: { workflow: { leg: 2 } } };
    setAppState(app, { ...initialAppState(), selectedMachine: remoteMachine, selectedProject: project, selectedWorkspace: workspace,
      selectedSession: { ...row, id: "selected-other" }, sessions: [row] });
    const contexts: SessionLabelContext[] = [];
    await appPluginRegistry(app).register({ id: "workflow", plugin: adaptPublicPlugin({ apiVersion: 4, name: "Workflow", activate: () => ({ contributions: {
      sessionLabels: [{ id: "membership", items: (context) => {
        contexts.push(context);
        const leg = context.session.metadata?.["workflow"]?.["leg"];
        return [{ type: "text", text: typeof leg === "number" ? `Leg ${String(leg)}` : "Unknown leg" }];
      } }],
    } }) }) });
    const { host, panel } = await mountStandardSidebar(app);
    expect(panel.shadowRoot?.querySelector("#navigation-sessions .row-labels")?.textContent).toContain("Leg 2");
    const context = contexts.at(-1);
    if (context === undefined) throw new Error("Row callback not invoked");
    expect(context.session).toEqual({ id: row.id, cwd: row.cwd, metadata: row.metadata, archived: false, pending: false });
    expect(context.state.selectedSession?.id).toBe("selected-other");
    expect(context.state).not.toHaveProperty("sessions");
    expect(context.session).not.toHaveProperty("path");
    expect(context.session).not.toHaveProperty("firstMessage");
    expect(context.session.metadata).not.toBe(row.metadata);
    Reflect.set(context.session.metadata?.["workflow"] ?? {}, "leg", 99);
    expect(row.metadata.workflow.leg).toBe(2);
    expect(context.projects?.machineId).toBe(remoteMachine.id);

    const navigate = vi.fn(() => Promise.resolve());
    Reflect.set(app, "navigate", navigate);
    setAppState(app, initialAppState());
    await context.navigate({ projectId: workspace.projectId, workspaceId: workspace.id, tool: "workflow:panel", query: { item: "exact" } }, { mode: "patch" });
    expect(navigate).toHaveBeenCalledWith({ projectId: workspace.projectId, workspaceId: workspace.id,
      tool: "workflow:panel", query: { item: "exact" } }, { mode: "patch" }, remoteMachine.id);
    render(null, host);
  });

  it.each([
    { machineId: "local", archived: false, omitSession: false },
    { machineId: remoteMachine.id, archived: false, omitSession: false },
    { machineId: "local", archived: true, omitSession: false },
    { machineId: "local", archived: false, omitSession: true, omitWorkspace: false },
    { machineId: "local", archived: false, omitSession: true, omitWorkspace: true },
    { machineId: "local", archived: false, omitSession: false, omitWorkspace: true },
  ])("opens a Relay label without resetting the current chat ($machineId, archived: $archived, omitted: $omitSession, implicit workspace: $omitWorkspace)", async ({ machineId, archived, omitSession, omitWorkspace }) => {
    const selected = { ...runtimeRecoverySession(workspace), id: "conversation-12345", archived };
    const sessionRoute = omitSession ? undefined : selected.id;
    const params = new URLSearchParams({ project: project.id, view: "chat" });
    if (omitWorkspace !== true) {
      params.set("workspace", workspace.id);
      params.set("files.workspace.files--file", "keep.ts");
    }
    if (sessionRoute !== undefined) params.set("session", sessionRoute);
    if (machineId !== "local") params.set("machine", machineId);
    const browser = installBrowserWindow(`http://localhost/nested/pi/?${params}#anchor`);
    const app = createDetachedApp();
    const sessions = await installRuntimeRecoveryBoundaries(app, () => Promise.resolve([workspace]), selected);
    if (machineId !== "local") await markPluginLoadingReady(app, [machineId]);
    const selectedMachine = machineId === "local" ? undefined : remoteMachine;
    const row: SessionInfo = { ...selected, id: "relay-row", archived: false, metadata: {
      "@jmfederico/pi-relay": { version: 1, packetPath: "custom packets/workflow & notes", relayName: "workflow & notes", leg: "2" },
    } };
    const messages: ReturnType<typeof initialAppState>["messages"] = [{ role: "assistant", parts: [{ type: "text", text: "Keep this transcript" }] }];
    setAppState(app, { ...initialAppState(), selectedMachine, projects: [project], selectedProject: project,
      workspaces: [workspace], selectedWorkspace: workspace, sessions: [selected, row], selectedSession: selected,
      messages, mainView: "chat", workspaceTool: TERMINAL_PANEL_ID });
    // Match the external loader's public-to-internal callback boundary; the adapter
    // supplies detached public state before invoking the real package contribution.
    await appPluginRegistry(app).register({ id: "relay", plugin: adaptPublicPlugin(relayPlugin) });
    const clearSession = vi.spyOn(sessions, "clearActiveSession");
    const selectSession = vi.spyOn(sessions, "selectSession");
    const workspaces: unknown = Reflect.get(app, "workspaces");
    if (!(workspaces instanceof WorkspaceController)) throw new Error("Workspace controller unavailable");
    const selectWorkspace = vi.spyOn(workspaces, "selectWorkspace");
    const { host, panel } = await mountStandardSidebar(app);
    const button = panel.shadowRoot?.querySelector<HTMLButtonElement>('button[aria-label="Open Relay workflow & notes, leg 2"]');
    expect(button).toBeInstanceOf(HTMLButtonElement);
    button?.click();
    await vi.waitFor(() => { expect(appState(app).workspaceTool).toBe("relay:workspace.relays"); });

    expect(appState(app).selectedSession).toBe(selected);
    expect(appState(app).messages).toBe(messages);
    expect(clearSession).not.toHaveBeenCalled();
    expect(selectSession).not.toHaveBeenCalled();
    expect(selectWorkspace).not.toHaveBeenCalled();
    expect(browser.url.pathname).toBe("/nested/pi/");
    expect(browser.url.hash).toBe("#anchor");
    expect(browser.url.searchParams.get("session")).toBe(sessionRoute ?? null);
    expect(browser.url.searchParams.get("workspace")).toBe(workspace.id);
    expect(browser.url.searchParams.get("files.workspace.files--file")).toBe(omitWorkspace === true ? null : "keep.ts");
    expect(browser.url.searchParams.get("relay.workspace.relays--relay")).toBe("custom packets/workflow & notes");
    expect(browser.url.searchParams.get("view")).toBe("workspace");
    expect(browser.pushed).toHaveLength(1);
    expect(browser.replaced).toEqual([]);
    expect(historyUrl(browser.pushed, 0).searchParams.get("relay.workspace.relays--relay")).toBe("custom packets/workflow & notes");
    render(null, host);
  });

  it("patches from a workspace row without checking the open chat it knows nothing about", async () => {
    const browser = installBrowserWindow("http://localhost/app?project=project-1&workspace=workspace-1&session=session-next&view=chat");
    const app = createDetachedApp();
    const session = runtimeRecoverySession(workspace);
    await installRuntimeRecoveryBoundaries(app, () => Promise.resolve([workspace]), session);
    setAppState(app, { ...initialAppState(), projects: [project], selectedProject: project, workspaces: [workspace],
      selectedWorkspace: workspace, sessions: [session], selectedSession: session, mainView: "chat" });
    let row: PluginCallbackHelpers | undefined;
    const registry = appPluginRegistry(app);
    await registry.register({ id: "workflow", plugin: adaptPublicPlugin({ apiVersion: 6, name: "Workflow", activate: () => ({ contributions: {
      workspacePanels: [{ id: "panel", title: "Workflow", render: () => html`Workflow` }],
      workspaceLabels: [{ id: "row", items: ({ helpers }) => { row = helpers; return []; } }],
    } }) } satisfies PiWebPluginV6) });
    callAppMethod(app, "workspaceLabelItems", workspace);
    if (row === undefined) throw new Error("Missing workspace row helpers");
    await row.navigate({ view: "workspace", tool: "workflow:panel" }, { mode: "patch" });
    expect(browser.url.searchParams.get("session")).toBe(session.id);
    expect(browser.url.searchParams.get("tool")).toBe("workflow:panel");
    await expect((await row.for({ machineId: "local", projectId: project.id, workspaceId: workspace.id, sessionId: "elsewhere" }))
      .navigate({ view: "workspace" }, { mode: "patch" })).rejects.toMatchObject({ code: "not-selected" });
  });

  it.each([
    { kind: "action", toolRoute: "workflow:panel" },
    { kind: "panel", toolRoute: "workflow:panel" },
    { kind: "application", toolRoute: "workflow:panel" },
  ])("patches a query from a $kind context with independent history replacement (tool: $toolRoute)", async ({ kind, toolRoute }) => {
    const browser = installBrowserWindow(`http://localhost/app?project=project-1&workspace=workspace-1&session=session-next&tool=${encodeURIComponent(toolRoute)}&view=workspace&workflow.panel--item=old&legacy.panel--item=stale&files.workspace.files--file=keep.ts`);
    const app = createDetachedApp();
    const session = runtimeRecoverySession(workspace);
    const sessions = await installRuntimeRecoveryBoundaries(app, () => Promise.resolve([workspace]), session);
    await appPluginRegistry(app).register({ id: "workflow", plugin: { apiVersion: 4, name: "Workflow", activate: () => ({ contributions: {
      workspacePanels: [{ id: "panel", title: "Workflow", render: () => html`Workflow` }],
    } }) } });
    setAppState(app, { ...initialAppState(), projects: [project], selectedProject: project, workspaces: [workspace],
      selectedWorkspace: workspace, sessions: [session], selectedSession: session, workspaceTool: "workflow:panel", mainView: "workspace" });
    const selectSession = vi.spyOn(sessions, "selectSession");
    let navigate = createPluginRuntimeContext(app).navigate;
    if (kind === "panel") navigate = workspacePanelContextFromApp(app).navigate;
    if (kind === "application") {
      const context: unknown = callAppMethod(app, "createApplicationPanelContext");
      if (typeof context !== "object" || context === null || !("navigate" in context) || typeof context.navigate !== "function") {
        throw new Error("Application context unavailable");
      }
      const callback = context.navigate;
      navigate = async (destination, options) => { await Reflect.apply(callback, context, [destination, options]); };
    }
    await navigate({ query: { item: "new" } }, { mode: "patch", history: "replace" });
    expect(browser.pushed).toEqual([]);
    expect(browser.replaced).toHaveLength(1);
    expect(browser.url.searchParams.get("tool")).toBe(toolRoute);
    expect(browser.url.searchParams.get("workflow.panel--item")).toBe("new");
    expect(browser.url.searchParams.get("legacy.panel--item")).toBe("stale");
    expect(browser.url.searchParams.get("files.workspace.files--file")).toBe("keep.ts");
    expect(selectSession).not.toHaveBeenCalled();

    await navigate({ query: { item: "newer" } }, { mode: "patch" });
    expect(browser.pushed).toHaveLength(1);
    expect(historyUrl(browser.pushed, 0).searchParams.get("workflow.panel--item")).toBe("newer");
    window.history.back();
    await vi.waitFor(() => { expect(browser.url.searchParams.get("workflow.panel--item")).toBe("new"); });
    await callAsyncAppMethod(app, "restoreRoute", false);
    expect(appState(app).selectedSession).toBe(session);
    expect(selectSession).not.toHaveBeenCalled();
  });

  it.each([false, true])("patches a session destination without relisting unchanged ancestors (another workspace: %s)", async (otherWorkspace) => {
    const previous = { ...runtimeRecoverySession(workspace), id: "previous-session" };
    const targetWorkspace = otherWorkspace ? { ...workspace, id: "workspace-2", path: "/repo/tree" } : workspace;
    const next = runtimeRecoverySession(targetWorkspace);
    const browser = installBrowserWindow("http://localhost/app?project=project-1&workspace=workspace-1&session=previous-session&view=chat&files.workspace.files--file=keep.ts");
    const app = createDetachedApp();
    const sessions = await installRuntimeRecoveryBoundaries(app, () => Promise.resolve([workspace, targetWorkspace]), next);
    setAppState(app, { ...initialAppState(), projects: [project], selectedProject: project, workspaces: [workspace, targetWorkspace],
      selectedWorkspace: workspace, sessions: otherWorkspace ? [previous] : [previous, next], selectedSession: previous });
    const selectSession = vi.spyOn(sessions, "selectSession");
    await createPluginRuntimeContext(app).navigate({ sessionId: next.id, ...(otherWorkspace ? { workspaceId: targetWorkspace.id } : {}) }, { mode: "patch" });
    expect(browser.url.searchParams.get("project")).toBe(project.id);
    expect(browser.url.searchParams.get("workspace")).toBe(targetWorkspace.id);
    expect(browser.url.searchParams.get("session")).toBe(next.id);
    expect(browser.url.searchParams.get("files.workspace.files--file")).toBe(otherWorkspace ? null : "keep.ts");
    expect(appState(app).selectedSession?.id).toBe(next.id);
    expect(appState(app).selectedWorkspace?.id).toBe(targetWorkspace.id);
    expect(selectSession).toHaveBeenCalledOnce();
  });

  it.each([
    null, [], "project", { projectId: 12 }, { machineId: null }, { workspaceId: false }, { sessionId: {} }, { tool: 1 }, { view: "plugin:panel" },
    { query: null }, { query: [] }, { query: "raw query" }, { query: {} },
    { tool: "example:panel", query: {} },
    { tool: "example:panel", projectId: project.id, query: {} },
    { tool: "example:panel", workspaceId: workspace.id, query: {} },
    { tool: "malformed", projectId: project.id, workspaceId: workspace.id, query: {} },
    { tool: "example:panel", projectId: project.id, workspaceId: workspace.id, query: { "Bad key": "value" } },
    { tool: "example:panel", projectId: project.id, workspaceId: workspace.id, query: { item: {} } },
    { tool: "example:panel", projectId: project.id, workspaceId: workspace.id, query: { item: "x".repeat(4097) } },
  ])("rejects malformed plugin destinations without navigation or UI: %j", async (destination) => {
    const browser = installBrowserWindow("http://localhost/app?project=before");
    const app = createDetachedApp();
    const before = appState(app);
    await expect(Reflect.apply(createPluginRuntimeContext(app).navigate, undefined, [destination])).rejects.toBeInstanceOf(TypeError);
    expect(appState(app)).toBe(before);
    expect(browser.pushed).toEqual([]);
    expect(browser.replaced).toEqual([]);
  });

  describe("scoped plugin navigation validation", () => {
    async function captureNavigate(app: PiWebApp, kind: "label" | "message" | "displayed-message"): Promise<PluginRuntimeContext["navigate"]> {
      setVerifiedPluginMode(app, remoteMachine.id, "recovery-disabled");
      const session = runtimeRecoverySession(workspace);
      setAppState(app, { ...initialAppState(), selectedMachine: remoteMachine, selectedProject: project, selectedWorkspace: workspace,
        selectedSession: session, messages: [{ role: "user", entryId: "entry-1", parts: [{ type: "text", text: "Hello" }] }] });
      let navigate: PluginRuntimeContext["navigate"] | undefined;
      await appPluginRegistry(app).register({ id: "scoped-navigation", plugin: adaptPublicPlugin({ apiVersion: 4, name: "Scoped navigation", activate: () => ({ contributions: {
        sessionLabels: [{ id: "label", items: (context) => { navigate = context.navigate; return []; } }],
        messageActions: [
          { id: "entry", title: "Entry navigation", run: (context) => { navigate = context.navigate; } },
          { target: "display", id: "display", title: "Display navigation", run: (context) => { navigate = context.navigate; } },
        ],
      } }) }) });
      if (kind === "label") {
        callAppMethod(app, "sessionLabelItems", session);
      } else {
        await callAsyncAppMethod(app, kind === "message" ? "handleMessageAction" : "handleDisplayedMessageAction", {
          machine: remoteMachine, session, message: { entryId: "entry-1", role: "user", text: "Hello" },
        }, kind === "message" ? "scoped-navigation:entry" : "scoped-navigation:display");
      }
      if (navigate === undefined) throw new Error(`Missing ${kind} navigation callback`);
      return navigate;
    }

    it.each(["label", "message", "displayed-message"] as const)("rejects raw malformed %s destinations/options with a promise and no effects", async (kind) => {
      const browser = installBrowserWindow("http://localhost/nested/pi/?machine=remote-1&project=project-1&workspace=workspace-1&session=session-next&view=chat&files.workspace.files--file=keep.ts#anchor");
      const app = createDetachedApp();
      const navigate = await captureNavigate(app, kind);
      const before = appState(app);
      const beforeUrl = browser.url.href;
      const invalidValues: unknown[] = [null, [], ["project"], "project", "", 42, false, 42n, Symbol("invalid")];
      const malformedInputs = [
        ...[undefined, ...invalidValues].flatMap((destination) => [
          { destination, options: undefined }, { destination, options: { mode: "patch" } },
        ]),
        ...invalidValues.map((options) => ({ destination: {}, options })),
      ];
      for (const { destination, options } of malformedInputs) {
        // Direct invocation also catches synchronous throws before a promise is returned.
        const result: unknown = Reflect.apply(navigate, undefined, [destination, options]);
        expect(result).toBeInstanceOf(Promise);
        await expect(result).rejects.toBeInstanceOf(TypeError);
        expect(appState(app)).toBe(before);
        expect(browser.url.href).toBe(beforeUrl);
        expect(browser.pushed).toEqual([]);
        expect(browser.replaced).toEqual([]);
      }
    });

    it.each(["label", "message", "displayed-message"] as const)("preserves captured %s machine defaults and explicit patch null after selection changes", async (kind) => {
      const originalUrl = "http://localhost/nested/pi/?machine=remote-1&project=project-1&workspace=workspace-1&session=session-next&view=chat&files.workspace.files--file=keep.ts#anchor";
      const browser = installBrowserWindow(originalUrl);
      const app = createDetachedApp();
      const navigate = await captureNavigate(app, kind);
      setAppState(app, initialAppState());
      // This boundary owns publication, not the independent route-loading pipeline.
      Reflect.set(app, "restoreCommittedNavigation", () => Promise.resolve(false));

      await navigate({ view: "workspace" }, { mode: "patch" });
      expect(Object.fromEntries(browser.url.searchParams)).toEqual({ machine: remoteMachine.id, project: project.id, workspace: workspace.id,
        session: "session-next", view: "workspace", "files.workspace.files--file": "keep.ts" });

      browser.navigate(originalUrl.replace("machine=remote-1&", ""));
      await navigate({}, { mode: "patch" });
      expect(Object.fromEntries(browser.url.searchParams)).toEqual({ machine: remoteMachine.id, view: "chat" });

      browser.navigate(originalUrl);
      await navigate({ machineId: null }, { mode: "patch" });
      expect(Object.fromEntries(browser.url.searchParams)).toEqual({ view: "chat" });

      browser.navigate(originalUrl);
      await navigate({ projectId: project.id });
      expect(Object.fromEntries(browser.url.searchParams)).toEqual({ machine: remoteMachine.id, project: project.id });
      expect(browser.url.pathname).toBe("/nested/pi/");
      expect(browser.url.hash).toBe("#anchor");
      expect(browser.pushed).toHaveLength(4);
      expect(browser.replaced).toEqual([]);
    });
  });

  it.each(["action", "panel"])("publishes a complete plugin destination from a %s context and accepts supersession", async (kind) => {
    const browser = installBrowserWindow("http://localhost/app?machine=remote&project=old&workspace=old&session=old&tool=old%3Apanel&view=workspace&old.panel--key=value");
    const app = createDetachedApp();
    setAppState(app, { ...initialAppState(), selectedMachine: { id: "remote", name: "Remote", kind: "remote", createdAt: "now", updatedAt: "now" }, selectedWorkspace: workspace });
    // Isolate destination publication from restoration; false is the pipeline's superseded outcome.
    const restored = deferredValue<boolean>();
    Reflect.set(app, "restoreCommittedNavigation", () => restored.promise);
    const context = kind === "action" ? createPluginRuntimeContext(app) : workspacePanelContextFromApp(app);
    let settled = false;
    const navigating = context.navigate({ projectId: "new project" }).then(() => { settled = true; });
    expect(browser.url.searchParams.get("machine")).toBe("remote");
    expect(browser.url.searchParams.get("project")).toBe("new project");
    for (const key of ["workspace", "session", "tool", "view", "old.panel--key"]) expect(browser.url.searchParams.has(key)).toBe(false);
    expect(browser.pushed).toHaveLength(1);
    expect(settled).toBe(false);
    restored.resolve(false);
    await expect(navigating).resolves.toBeUndefined();
    expect(Object.values(appState(app).browserErrors)).toEqual([]);
  });

  it("publishes an exact tool query as part of a complete destination under nested paths", async () => {
    const browser = installBrowserWindow("http://localhost/nested/pi/?project=old&workspace=old&tool=old%3Apanel&old.panel--item=previous&unrelated=value#anchor");
    const app = createDetachedApp();
    Reflect.set(app, "restoreCommittedNavigation", () => Promise.resolve(false));
    await createPluginRuntimeContext(app).navigate({ machineId: remoteMachine.id, projectId: project.id, workspaceId: workspace.id,
      tool: "workflow:panel", view: "workspace", query: { item: "exact / packet & name", legs: [2, 3], archived: false } });
    expect(browser.url.pathname).toBe("/nested/pi/");
    expect(browser.url.hash).toBe("#anchor");
    expect(browser.url.searchParams.get("unrelated")).toBe("value");
    expect(browser.url.searchParams.has("old.panel--item")).toBe(false);
    expect(browser.url.searchParams.get("machine")).toBe(remoteMachine.id);
    expect(browser.url.searchParams.get("tool")).toBe("workflow:panel");
    expect(browser.url.searchParams.get("workflow.panel--item")).toBe("exact / packet & name");
    expect(browser.url.searchParams.getAll("workflow.panel--legs")).toEqual(["2", "3"]);
    expect(browser.url.searchParams.get("workflow.panel--archived")).toBe("false");
    expect(browser.pushed).toHaveLength(1);
    expect(machineNavigationSnapshot(app, remoteMachine.id)?.surface.contributionQuery).toEqual({
      "workflow.panel--item": "exact / packet & name", "workflow.panel--legs": ["2", "3"], "workflow.panel--archived": "false",
    });
  });

  it("restores the exact query into the target panel's scoped context", async () => {
    installBrowserWindow("http://localhost/app?project=project-1&workspace=workspace-1");
    const app = createDetachedApp();
    await markPluginLoadingReady(app);
    let received: WorkspacePanelContext | undefined;
    await appPluginRegistry(app).register({ id: "workflow", plugin: { apiVersion: 4, name: "Workflow", activate: () => ({ contributions: {
      workspacePanels: [{ id: "panel", title: "Workflow", render: (context) => { received = context; return html`<p>Workflow</p>`; } }],
    } }) } });
    setAppState(app, { ...initialAppState(), selectedProject: project, selectedWorkspace: workspace, projects: [project], workspaces: [workspace] });
    await createPluginRuntimeContext(app).navigate({ projectId: project.id, workspaceId: workspace.id, tool: "workflow:panel", view: "workspace",
      query: { item: "packet-name" } });
    const host = document.createElement("div");
    document.body.append(host);
    render(callAppMethod(app, "renderWorkspacePanel"), host);
    const panel = host.querySelector("workspace-panel");
    if (!(panel instanceof WorkspacePanel)) throw new Error("Workspace panel not rendered");
    await panel.updateComplete;
    expect(received?.navigation?.query).toEqual({ item: "packet-name" });
    expect(received?.workspace.id).toBe(workspace.id);
    expect(appState(app).workspaceTool).toBe("workflow:panel");
    render(null, host);
  });

  it("restores a plugin session destination without starting a session", async () => {
    installBrowserWindow("http://localhost/app");
    const app = createDetachedApp();
    const session = runtimeRecoverySession(workspace);
    setAppState(app, { ...initialAppState(), projects: [project] });
    const sessions = await installRuntimeRecoveryBoundaries(app, () => Promise.resolve([workspace]), session);
    const start = vi.spyOn(sessions, "beginSessionStart");
    const context = createPluginRuntimeContext(app);
    await context.navigate({ machineId: "local", projectId: project.id, workspaceId: workspace.id, sessionId: session.id, view: "chat" });
    expect(appState(app).selectedSession?.id).toBe(session.id);
    expect(appState(app).mainView).toBe("chat");
    expect(start).not.toHaveBeenCalled();
  });

  // Restoration tests own the missing machine/project/workspace/session matrix;
  // this case owns the plugin promise contract when restoration displays an error.
  it("resolves plugin route failures through unavailable UI", async () => {
    const browser = installBrowserWindow("http://localhost/app");
    const app = createDetachedApp();
    setAppState(app, { ...initialAppState(), projects: [project] });
    await markPluginLoadingReady(app);
    await expect(createPluginRuntimeContext(app).navigate({ projectId: "missing-project", view: "chat" })).resolves.toBeUndefined();
    expect(browser.url.searchParams.get("project")).toBe("missing-project");
    expect(callAppMethod(app, "sessionEmptyMessage")).toContain("Project not found: missing-project");
    expect(browser.pushed).toHaveLength(1);
  });

  it("leaves malformed tool IDs to the host's unavailable UI rather than rejecting", async () => {
    const tool = "missing";
    const browser = installBrowserWindow("http://localhost/app");
    const app = createDetachedApp();
    setAppState(app, { ...initialAppState(), projects: [project] });
    await installRuntimeRecoveryBoundaries(app, () => Promise.resolve([workspace]), runtimeRecoverySession(workspace));
    await expect(createPluginRuntimeContext(app).navigate({ projectId: project.id, workspaceId: workspace.id, view: "workspace", tool })).resolves.toBeUndefined();
    expect(browser.url.searchParams.get("tool")).toBe(tool);
    await expectWorkspaceContentError(app, `Workspace panel unavailable: ${tool}`);
  });

  it("rejects an async navigation whose tool/view origin changed in the URL", async () => {
    const browser = installBrowserWindow("http://localhost/app?project=project-1&workspace=workspace-1&tool=core%3Aworkspace.terminal&view=chat");
    const app = createDetachedApp();
    const destination: MachineNavigationSnapshot = {
      machineId: "local",
      projectId: project.id,
      workspaceId: workspace.id,
      tool: "core:workspace.terminal",
      view: "workspace",
      surface: {},
    };
    browser.navigate("http://localhost/app?project=project-1&workspace=workspace-1&tool=core%3Aworkspace.terminal&view=workspace");

    const result = await callAppMethod(app, "commitAndRestoreNavigation", destination, {
      expected: {
        machineId: "local",
        projectId: project.id,
        workspaceId: workspace.id,
        tool: "core:workspace.terminal",
        view: "chat",
      },
    });

    expect(result).toBe(false);
    expect(browser.url.searchParams.get("view")).toBe("workspace");
  });

  it("routes selected-panel, route, activity, and refresh-current invalidation through the generic seam", async () => {
    const app = createApp();
    setAppState(app, {
      ...initialAppState(),
      selectedWorkspace: workspace,
      workspaces: [workspace],
      workspaceTool: "browser-only:workspace.panel",
      mainView: "workspace",
    });
    await installTestTerminalComposition(app, "local");
    const invalidated = vi.fn<(context: WorkspacePanelContext, invalidation?: WorkspaceInvalidation) => void>();
    await appPluginRegistry(app).register({ id: "browser-only", plugin: pluginWithPanel("Browser only", invalidated) });

    await callAsyncAppMethod(app, "refreshCurrentWorkspaceSurface");
    await callAsyncAppMethod(app, "refreshRestoredWorkspaceTool", "browser-only:workspace.panel");
    callAppMethod(app, "refreshSelectedWorkspaceTool", "browser-only:workspace.panel");
    await Promise.resolve();

    const actions = callAppMethod(app, "getDefaultActions");
    if (!Array.isArray(actions)) throw new Error("PiWebApp default actions were unavailable");
    const refreshCurrent = actions.find((candidate): candidate is { id: string; run: () => void | Promise<void> } => isAction(candidate) && candidate.id === "core:workspace.refresh-current");
    await refreshCurrent?.run();

    const workingSession = { ...runtimeRecoverySession(workspace), id: "session-1" };
    setAppState(app, { ...initialAppState(), selectedWorkspace: workspace, workspaces: [workspace], sessions: [workingSession], workspaceTool: "browser-only:workspace.panel" });
    callAppMethod(app, "handleRealtimeEvent", "local", { type: "activity.update", activity: { sessionId: workingSession.id, phase: "active", label: "working", at: "now" } });
    callAppMethod(app, "handleRealtimeEvent", "local", { type: "activity.update", activity: { sessionId: workingSession.id, phase: "idle", label: "idle", at: "now" } });
    await Promise.resolve();

    expect(invalidated).toHaveBeenCalledTimes(5);
    const agentCall = invalidated.mock.calls[4];
    expect(agentCall?.[0].machine.id).toBe("local");
    expect(agentCall?.[0].workspace.id).toBe("workspace-1");
    expect(agentCall?.[1]).toEqual({ reason: "agent-activity", resources: ["workspace.files"] });
  });

  it("keeps legacy refreshFiles behavior through scoped workspace.files invalidation", async () => {
    const app = createApp();
    setAppState(app, {
      ...initialAppState(),
      selectedWorkspace: workspace,
      workspaces: [workspace],
      workspaceTool: "core:workspace.files",
    });
    await installTestTerminalComposition(app, "local");
    let finishSubscription: () => void = () => undefined;
    const subscription = new Promise<void>((resolve) => { finishSubscription = resolve; });
    const subscribed = vi.fn<(context: WorkspacePanelContext, invalidation?: WorkspaceInvalidation) => Promise<void>>(() => subscription);
    const legacy = vi.fn();
    await appPluginRegistry(app).register({
      id: "browser-only",
      plugin: {
        apiVersion: 4,
        name: "Browser only",
        activate: ({ html }) => ({
          contributions: {
            workspacePanels: [
              { id: "resource", title: "Resource", invalidationResources: ["workspace.files"], onInvalidate: subscribed, render: () => html`<p>Resource</p>` },
              { id: "legacy", title: "Legacy", onInvalidate: legacy, render: () => html`<p>Legacy</p>` },
            ],
          },
        }),
      },
    });
    const runtime = createPluginRuntimeContext(app);
    const refreshFiles: unknown = Reflect.get(runtime, "refreshFiles");
    if (!isAsyncVoidCallback(refreshFiles)) throw new Error("Legacy refreshFiles runtime alias was unavailable");
    let aliasSettled = false;
    const aliasCompletion = Promise.resolve(refreshFiles()).then(() => { aliasSettled = true; });
    await Promise.resolve();

    expect(subscribed).toHaveBeenCalledOnce();
    expect(aliasSettled).toBe(false);
    finishSubscription();
    await aliasCompletion;
    expect(aliasSettled).toBe(true);
    expect(subscribed).toHaveBeenCalledOnce();
    const call = subscribed.mock.calls[0];
    expect(call?.[0].machine.id).toBe("local");
    expect(call?.[0].workspace.id).toBe("workspace-1");
    expect(call?.[1]).toEqual({ reason: "manual", resources: ["workspace.files"] });
    expect(legacy).not.toHaveBeenCalled();
  });

  it("binds panel navigation snapshots and writes to the selected machine/workspace only", async () => {
    const runtimePluginId = machineScopedPluginId("remote-1", "browser-only");
    const panelId: QualifiedContributionId = `${runtimePluginId}:workspace.panel`;
    const queryKey = `${runtimePluginId}.workspace.panel--file`;
    const browser = installBrowserWindow(`http://localhost/app?machine=remote-1&project=project-1&workspace=workspace-1&${queryKey}=canonical.ts&browser-only.workspace.panel--file=source.ts&browser-only.workspace.panel--mode=preview&legacy.workspace.panel--unrelated=ignored`);
    const app = createDetachedApp();
    setAppState(app, {
      ...initialAppState(),
      selectedMachine: remoteMachine,
      selectedProject: project,
      selectedWorkspace: workspace,
      workspaces: [workspace],
      workspaceTool: "browser-only:workspace.panel",
      mainView: "workspace",
    });
    setVerifiedPluginMode(app, "local", "recovery-disabled");
    setVerifiedPluginMode(app, remoteMachine.id, "recovery-disabled");
    let navigation: WorkspacePanelNavigationV1 | undefined;
    await appPluginRegistry(app).register({
      id: runtimePluginId,
      sourcePluginId: "browser-only",
      machineId: "remote-1",
      plugin: {
        apiVersion: 4,
        name: "Browser only",
        activate: ({ html }) => ({
          contributions: {
            workspacePanels: [{
              id: "workspace.panel",
              title: "Panel",
              render: (context) => {
                navigation = context.navigation;
                return html`<p>Panel</p>`;
              },
            }],
          },
        }),
      },
    });
    const panel = appPluginRegistry(app).getWorkspacePanels().find(({ id }) => id === panelId);
    const context = workspacePanelContextFromApp(app);

    panel?.render(context);

    expect(navigation).toMatchObject({
      version: 1,
      contributionId: panelId,
      query: { file: "canonical.ts", mode: "preview" },
    });
    const firstSnapshot = navigation;
    firstSnapshot?.set("file", "src/main.ts");
    expect(browser.pushed).toHaveLength(1);
    expect(browser.url.searchParams.get(queryKey)).toBe("src/main.ts");
    expect(browser.url.searchParams.has("browser-only.workspace.panel--file")).toBe(false);
    expect(browser.url.searchParams.get("legacy.workspace.panel--unrelated")).toBe("ignored");
    expect(machineNavigationSnapshot(app, "remote-1")?.surface.contributionQuery).toMatchObject({
      [queryKey]: "src/main.ts",
      "browser-only.workspace.panel--mode": "preview",
    });

    browser.navigate("http://localhost/app?machine=remote-1&project=project-1&workspace=workspace-1&browser-only.workspace.panel--file=back.ts");
    panel?.render(workspacePanelContextFromApp(app));
    expect(navigation?.query).toEqual({ file: "back.ts" });
    expect(firstSnapshot?.query).toEqual({ file: "canonical.ts", mode: "preview" });

    const writesBeforeStaleSurfaceSet = browser.pushed.length;
    browser.navigate("http://localhost/app?machine=remote-1&project=project-1&workspace=workspace-1&view=chat&browser-only.workspace.panel--file=back.ts");
    firstSnapshot?.set("mode", "surface-stale");
    expect(browser.pushed).toHaveLength(writesBeforeStaleSurfaceSet);
    expect(browser.url.searchParams.has("browser-only.workspace.panel--mode")).toBe(false);

    browser.navigate("http://localhost/app?machine=other&project=project-1&workspace=workspace-1&browser-only.workspace.panel--file=other.ts");
    panel?.render(workspacePanelContextFromApp(app));
    expect(navigation?.query).toEqual({});
    const writesBeforeStaleSet = browser.pushed.length;
    firstSnapshot?.set("mode", "raw");
    expect(browser.pushed).toHaveLength(writesBeforeStaleSet);
    expect(browser.url.searchParams.get("browser-only.workspace.panel--mode")).toBeNull();
  });

  it("restores and atomically patches application panel query state without a workspace", async () => {
    const initial = "http://localhost/app?tool=example%3Adashboard&view=workspace&example.dashboard--page=history&example.dashboard--offset=20&unrelated=keep";
    const browser = installBrowserWindow(initial);
    const app = createDetachedApp();
    await markPluginLoadingReady(app, ["local"]);
    setVerifiedPluginMode(app, "local", "recovery-disabled");
    const inspect = vi.fn<(navigation: WorkspacePanelNavigationV1 | undefined) => void>();
    await appPluginRegistry(app).register({
      id: "example",
      plugin: {
        apiVersion: 4,
        name: "Dashboard",
        activate: ({ html }) => ({
          contributions: { applicationPanels: [{
            id: "dashboard", title: "Dashboard",
            visible: (context) => { inspect(context.navigation); return true; },
            render: () => html`Dashboard`,
          }] },
        }),
      },
    });
    const readNavigation = () => {
      callAppMethod(app, "visibleWorkspacePanels");
      const navigation = inspect.mock.lastCall?.[0];
      if (navigation?.patch === undefined) throw new Error("Panel query patch is unavailable");
      return navigation;
    };
    await callAsyncAppMethod(app, "restoreRoute", true);
    expect(appState(app).workspaceTool).toBe("example:dashboard");
    const history = readNavigation();
    expect(history.query).toEqual({ page: "history", offset: "20" });
    const initialPushes = browser.pushed.length;
    history.patch?.({ page: "task", task: "task-1" });
    expect(browser.pushed).toHaveLength(initialPushes + 1);
    expect(browser.url.searchParams.get("example.dashboard--task")).toBe("task-1");
    expect(browser.url.searchParams.get("unrelated")).toBe("keep");
    expect(machineNavigationSnapshot(app, "local")?.surface.contributionQuery).toEqual({
      "example.dashboard--page": "task", "example.dashboard--offset": "20", "example.dashboard--task": "task-1",
    });
    callAppMethod(app, "replaceNavigationUrl");
    const task = readNavigation();
    expect(task.query).toEqual({ page: "task", offset: "20", task: "task-1" });

    browser.navigate(initial);
    task.patch?.({ page: "task", task: "obsolete" });
    expect(browser.pushed).toHaveLength(initialPushes + 1);
    await callAsyncAppMethod(app, "restoreRoute", false);
    expect(readNavigation().query).toEqual({ page: "history", offset: "20" });
  });

  it("ignores terminal actions from a stale workspace panel context", async () => {
    const nextProject: Project = { id: "project-next", name: "Next project", path: "/next", createdAt: "now" };
    const nextWorkspace: Workspace = { id: "workspace-next", projectId: nextProject.id, path: "/next", label: "Next", isMain: true, effectiveConfig: {} };
    const browser = installBrowserWindow("http://localhost/app?project=project-1&workspace=workspace-1&view=chat");
    const app = createDetachedApp();
    await installTestTerminalComposition(app, "local");
    setAppState(app, {
      ...initialAppState(),
      selectedProject: project,
      selectedWorkspace: workspace,
      workspaces: [workspace],
      workspaceTool: TERMINAL_PANEL_ID,
      mainView: "chat",
    });
    const staleContext = workspacePanelContextFromApp(app);
    browser.navigate("http://localhost/app?project=project-next&workspace=workspace-next&view=chat");
    setAppState(app, {
      ...appState(app),
      selectedProject: nextProject,
      selectedWorkspace: nextWorkspace,
      workspaces: [nextWorkspace],
    });

    staleContext.terminal.open({ terminalId: "stale-terminal" });
    const command = staleContext.terminal.runCommand({ title: "Stale command", command: "echo stale", open: true });

    await expect(command).rejects.toThrow("Workspace panel context is no longer current");
    expect(browser.pushed).toHaveLength(0);
    expect(browser.url.searchParams.get("project")).toBe(nextProject.id);
    expect(browser.url.searchParams.get("workspace")).toBe(nextWorkspace.id);
  });

  it("rejects retained terminal callbacks after same-workspace surface navigation", async () => {
    const browser = installBrowserWindow(`http://localhost/app?project=project-1&workspace=workspace-1&tool=${encodeURIComponent(TERMINAL_PANEL_ID)}&view=workspace`);
    const app = createDetachedApp();
    await installTestTerminalComposition(app, "local");
    setAppState(app, {
      ...initialAppState(),
      selectedProject: project,
      selectedWorkspace: workspace,
      workspaces: [workspace],
      workspaceTool: TERMINAL_PANEL_ID,
      mainView: "workspace",
    });
    const staleContext = workspacePanelContextFromApp(app);

    browser.navigate(`http://localhost/app?project=project-1&workspace=workspace-1&tool=${encodeURIComponent(TERMINAL_PANEL_ID)}&view=chat`);
    setAppState(app, { ...appState(app), mainView: "chat" });

    staleContext.terminal.open({ terminalId: "stale-terminal" });
    const command = staleContext.terminal.runCommand({ title: "Stale command", command: "echo stale", open: true });

    await expect(command).rejects.toThrow("Workspace panel context is no longer current");
    expect(browser.pushed).toHaveLength(0);
    expect(browser.replaced).toHaveLength(0);
    expect(browser.url.searchParams.get("view")).toBe("chat");
  });

  it("keeps retained terminal callbacks valid across unrelated workspace query changes", async () => {
    const browser = installBrowserWindow(`http://localhost/app?project=project-1&workspace=workspace-1&tool=${encodeURIComponent(TERMINAL_PANEL_ID)}&view=workspace&browser-only.workspace.panel--file=old.ts`);
    const app = createDetachedApp();
    await installTestTerminalComposition(app, "local");
    setAppState(app, {
      ...initialAppState(),
      selectedProject: project,
      selectedWorkspace: workspace,
      workspaces: [workspace],
      workspaceTool: TERMINAL_PANEL_ID,
      mainView: "workspace",
    });
    const context = workspacePanelContextFromApp(app);

    browser.navigate(`http://localhost/app?project=project-1&workspace=workspace-1&tool=${encodeURIComponent(TERMINAL_PANEL_ID)}&view=workspace&browser-only.workspace.panel--file=new.ts`);
    context.terminal.open({ terminalId: "current-terminal" });
    await vi.waitFor(() => {
      expect(browser.url.searchParams.get("pi-web.terminal.workspace.terminal--terminal")).toBe("current-terminal");
    });
    context.terminal.open({ terminalId: "current-terminal-2" });
    await vi.waitFor(() => {
      expect(browser.url.searchParams.get("pi-web.terminal.workspace.terminal--terminal")).toBe("current-terminal-2");
    });
  });

  it("keeps Terminal selection unchanged when the real host rejects a retained panel setter", () => {
    const browser = installBrowserWindow(`http://localhost/app?project=project-1&workspace=workspace-1&tool=${encodeURIComponent(TERMINAL_PANEL_ID)}&view=workspace&pi-web.terminal.workspace.terminal--terminal=terminal-old`);
    const app = createDetachedApp();
    setAppState(app, {
      ...initialAppState(),
      selectedProject: project,
      selectedWorkspace: workspace,
      workspaces: [workspace],
      workspaceTool: TERMINAL_PANEL_ID,
      mainView: "workspace",
    });
    const freshness: NavigationFreshness = { generation: 1, scope: ["tool", "view"], isCurrent: () => true };
    const navigation: unknown = callAppMethod(
      app,
      "createPanelNavigation",
      workspace,
      { id: "local", name: "local", kind: "local" },
      TERMINAL_PANEL_ID,
      TERMINAL_PANEL_ID,
      undefined,
      freshness,
    );
    if (!isWorkspacePanelNavigation(navigation)) throw new Error("Workspace panel navigation was unavailable");

    const runtime = new TerminalBrowserRuntime(new InMemoryTerminalSelectionMemory());
    const { machine, workspace: boundWorkspace, host } = workspacePanelContextFromApp(app);
    const context: TerminalContext = { machine, host, workspace: {
      scope: "workspace", workspace: boundWorkspace, peer: { request: vi.fn() }, navigation,
    } };
    const selectionScope = runtime.selectionScope(context);

    expect(runtime.selectTerminal(context, "terminal-current")).toBe(true);
    expect(runtime.selection.latestTerminalId(selectionScope)).toBe("terminal-current");
    expect(browser.url.searchParams.get("pi-web.terminal.workspace.terminal--terminal")).toBe("terminal-current");

    browser.navigate(`http://localhost/app?project=project-1&workspace=workspace-1&tool=${encodeURIComponent(TERMINAL_PANEL_ID)}&view=workspace&pi-web.terminal.workspace.terminal--terminal=terminal-newer`);
    expect(runtime.selectTerminal(context, "terminal-stale")).toBe(false);
    expect(runtime.selectTerminal(context, undefined)).toBe(false);

    expect(runtime.selection.latestTerminalId(selectionScope)).toBe("terminal-current");
    expect(browser.url.searchParams.get("pi-web.terminal.workspace.terminal--terminal")).toBe("terminal-newer");
  });

  it("keeps workspace refresh completion independent of panel surface freshness", async () => {
    const browser = installBrowserWindow("http://localhost/app?project=project-1&workspace=workspace-1&tool=core%3Aworkspace.terminal&view=workspace");
    const app = createDetachedApp();
    setAppState(app, {
      ...initialAppState(),
      selectedProject: project,
      selectedWorkspace: workspace,
      workspaces: [workspace],
      workspaceTool: "core:workspace.terminal",
      mainView: "workspace",
    });
    let resolveRefresh: (() => void) | undefined;
    const refreshCompletion = new Promise<void>((resolve) => { resolveRefresh = resolve; });
    const invalidated = vi.fn<(context: WorkspacePanelContext, invalidation?: WorkspaceInvalidation) => Promise<void>>(() => refreshCompletion);
    setVerifiedPluginMode(app, "local", "recovery-disabled");
    await appPluginRegistry(app).register({ id: "browser-only", plugin: pluginWithPanel("Browser only", invalidated) });

    const refreshing: unknown = callAppMethod(app, "invalidateWorkspaceResources", workspace, { id: "local", name: "local", kind: "local" }, {
      reason: "manual",
      resources: ["workspace.files"],
    });
    if (!(refreshing instanceof Promise)) throw new Error("Workspace refresh did not return a promise");
    await vi.waitFor(() => { expect(invalidated).toHaveBeenCalledOnce(); });
    browser.navigate("http://localhost/app?project=project-1&workspace=workspace-1&tool=core%3Aworkspace.terminal&view=chat");
    resolveRefresh?.();
    await refreshing;

    expect(invalidated).toHaveBeenCalledOnce();
  });

  it("restores Files current routes and query-only history through the real runtime invalidation path", async () => {
    const browser = installBrowserWindow("http://localhost/app?project=project-1&workspace=workspace-1&tool=files%3Aworkspace.files&view=workspace&files.workspace.files--file=initial.ts&files.workspace.files--mode=preview&core.workspace.files--file=ignored.ts");
    const app = createDetachedApp();
    setAppState(app, {
      ...initialAppState(),
      selectedProject: project,
      selectedWorkspace: workspace,
      workspaces: [workspace],
      workspaceTool: TERMINAL_PANEL_ID,
      mainView: "chat",
    });
    if (!Reflect.set(app, "gatewayPluginLoadPromise", Promise.resolve())) throw new Error("Could not mark gateway plugins loaded");
    if (!Reflect.set(app, "gatewayPluginLoadAttemptComplete", true)) throw new Error("Could not mark gateway plugin loading complete");
    await installTestTerminalComposition(app, "local");

    const runtime = new FilesRuntime();
    const readFile = vi.fn<WorkspaceFilesCapabilityV1["readFile"]>((path) => Promise.resolve({
      path,
      encoding: "utf8",
      size: path.length,
      modifiedAt: "2026-06-25T00:00:00.000Z",
      content: `loaded:${path}`,
      truncated: false,
      binary: false,
    }));
    const files = testWorkspaceFiles({ readFile });
    const contexts: PublicWorkspacePanelContext[] = [];
    await registerFilesRuntimePanel(app, runtime, files, contexts);

    await callAsyncAppMethod(app, "restoreRoute", false);
    const initialContext = contexts[0];
    if (initialContext === undefined) throw new Error("Files did not receive the current route context");
    await vi.waitFor(() => { expect(runtime.snapshot(initialContext).selectedFileContent?.content).toBe("loaded:initial.ts"); });

    expect(appState(app)).toMatchObject({
      workspaceTool: "files:workspace.files",
      mainView: "workspace",
    });
    expect(contexts[0]?.navigation).toMatchObject({
      version: 1,
      contributionId: "files:workspace.files",
      query: { file: "initial.ts", mode: "preview" },
    });

    browser.navigate("http://localhost/app?project=project-1&workspace=workspace-1&tool=files%3Aworkspace.files&view=workspace&files.workspace.files--file=back.ts");
    callAppMethod(app, "onPopState");
    await vi.waitFor(() => { expect(contexts).toHaveLength(2); });
    const backContext = contexts[1];
    if (backContext === undefined) throw new Error("Files did not receive the query-only history context");
    await vi.waitFor(() => { expect(runtime.snapshot(backContext).selectedFileContent?.content).toBe("loaded:back.ts"); });

    expect(contexts).toHaveLength(2);
    expect(contexts[1]?.navigation).toMatchObject({
      version: 1,
      contributionId: "files:workspace.files",
      query: { file: "back.ts" },
    });
    expect(readFile.mock.calls.map(([path]) => path)).toEqual(["initial.ts", "back.ts"]);
  });

  it("restores Terminal query-only history through its real runtime invalidation", async () => {
    const browser = installBrowserWindow("http://localhost/app?project=project-1&workspace=workspace-1&tool=pi-web.terminal%3Aworkspace.terminal&view=workspace&pi-web.terminal.workspace.terminal--terminal=terminal-1&core.workspace.terminal--terminal=ignored-terminal");
    const app = createDetachedApp();
    setAppState(app, {
      ...initialAppState(),
      selectedProject: project,
      selectedWorkspace: workspace,
      workspaces: [workspace],
      workspaceTool: TERMINAL_PANEL_ID,
      mainView: "workspace",
    });
    if (!Reflect.set(app, "gatewayPluginLoadPromise", Promise.resolve())) throw new Error("Could not mark gateway plugins loaded");
    if (!Reflect.set(app, "gatewayPluginLoadAttemptComplete", true)) throw new Error("Could not mark gateway plugin loading complete");
    const runtime = new TerminalBrowserRuntime(new InMemoryTerminalSelectionMemory());
    const restoredTerminalIds: (string | undefined)[] = [];
    await appPluginRegistry(app).register({
      id: "pi-web.terminal",
      sourcePluginId: "pi-web.terminal",
      machineSpecific: true,
      backendRevision: "local-terminal-r1",
      pairedRequestVersion: 1,
      pairedChannelVersion: 1,
      plugin: {
        apiVersion: 4,
        name: "Terminal",
        activate: ({ html }) => ({
          provides: [{ capability: TERMINAL_BROWSER_FACADE_CAPABILITY, value: testTerminalFacade() }],
          contributions: {
            workspacePanels: [{
              id: "workspace.terminal",
              title: "Terminal",
              onInvalidate: (context) => {
                if (context.peer === undefined) throw new Error("Expected workspace Terminal peer");
                const runtimeContext: TerminalContext = {
                  machine: context.machine,
                  host: context.host,
                  workspace: {
                    scope: "workspace", workspace: context.workspace, peer: context.peer,
                    ...(context.navigation === undefined ? {} : { navigation: context.navigation }),
                  },
                };
                restoredTerminalIds.push(runtime.selectedTerminalId(runtimeContext));
                return runtime.invalidate(runtimeContext);
              },
              render: () => html`<p>Terminal</p>`,
            }],
          },
        }),
      },
    });
    const compositions: unknown = Reflect.get(app, "requiredTerminalByMachine");
    if (!(compositions instanceof Map)) throw new Error("PiWebApp required Terminal composition map was unavailable");
    compositions.set("local", {
      binding: {
        registrationPluginId: "pi-web.terminal",
        sourcePluginId: "pi-web.terminal",
        backendRevision: "local-terminal-r1",
        pairedRequestVersion: 1,
        pairedChannelVersion: 1,
      },
      facade: testTerminalFacade(),
    });
    setVerifiedPluginMode(app, "local", "required");
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response("[]", { status: 200, headers: { "content-type": "application/json" } }))));

    await callAsyncAppMethod(app, "restoreRoute", false);
    expect(restoredTerminalIds).toEqual(["terminal-1"]);

    browser.navigate("http://localhost/app?project=project-1&workspace=workspace-1&tool=pi-web.terminal%3Aworkspace.terminal&view=workspace&pi-web.terminal.workspace.terminal--terminal=terminal-2");
    callAppMethod(app, "onPopState");
    await vi.waitFor(() => { expect(restoredTerminalIds).toEqual(["terminal-1", "terminal-2"]); });
  });

  it("restores remembered Files navigation through machine A→B→A before each selection settles", async () => {
    const machineA: Machine = { id: "local", name: "Machine A", kind: "local", createdAt: "now", updatedAt: "now" };
    const machineB: Machine = { id: "remote-b", name: "Machine B", kind: "remote", createdAt: "now", updatedAt: "now" };
    const projectA: Project = { id: "project-a", name: "Project A", path: "/repo-a", createdAt: "now" };
    const projectB: Project = { id: "project-b", name: "Project B", path: "/repo-b", createdAt: "now" };
    const workspaceA: Workspace = { id: "workspace-a", projectId: projectA.id, path: "/repo-a", label: "A", isMain: true, effectiveConfig: {} };
    const workspaceB: Workspace = { id: "workspace-b", projectId: projectB.id, path: "/repo-b", label: "B", isMain: true, effectiveConfig: {} };
    const browser = installBrowserWindow("http://localhost/app?project=project-a&workspace=workspace-a&tool=files%3Aworkspace.files&view=workspace&files.workspace.files--file=a.ts&files.workspace.files--mode=raw");
    const app = createDetachedApp();
    if (!Reflect.set(app, "schedulePiWebStatusRefresh", () => undefined)) throw new Error("Could not stub deferred status refresh");
    setAppState(app, {
      ...initialAppState(),
      machines: [machineA, machineB],
      selectedMachine: machineA,
      projects: [projectA],
      selectedProject: projectA,
      workspaces: [workspaceA],
      selectedWorkspace: workspaceA,
      workspaceTool: "files:workspace.files",
      mainView: "workspace",
    });
    await markPluginLoadingReady(app, [machineB.id]);
    if (!Reflect.set(app, "restoreRouteMachine", (route: { machineId?: string | undefined }) => {
      const target = (route.machineId ?? "local") === machineB.id
        ? { machine: machineB, project: projectB, workspace: workspaceB }
        : { machine: machineA, project: projectA, workspace: workspaceA };
      setAppState(app, {
        ...appState(app),
        selectedMachine: target.machine,
        projects: [target.project],
        selectedProject: target.project,
        workspaces: [target.workspace],
        selectedWorkspace: target.workspace,
        selectedSession: undefined,
        error: "",
      });
      return Promise.resolve(true);
    })) throw new Error("Could not stub machine route selection");

    type TestFileContent = Awaited<ReturnType<WorkspaceFilesCapabilityV1["readFile"]>>;
    const pendingReads: { path: string; resolve: (content: TestFileContent) => void }[] = [];
    const readFile = vi.fn<WorkspaceFilesCapabilityV1["readFile"]>((path) => new Promise<TestFileContent>((resolve) => {
      pendingReads.push({ path, resolve });
    }));
    const resolveRead = (index: number) => {
      const request = pendingReads[index];
      if (request === undefined) throw new Error(`Missing pending file read ${String(index)}`);
      request.resolve({
        path: request.path,
        encoding: "utf8",
        size: request.path.length,
        modifiedAt: "2026-06-25T00:00:00.000Z",
        content: `loaded:${request.path}`,
        truncated: false,
        binary: false,
      });
    };
    const runtime = new FilesRuntime();
    const contexts: PublicWorkspacePanelContext[] = [];
    await registerFilesRuntimePanel(app, runtime, testWorkspaceFiles({ readFile }), contexts);
    rememberMachineNavigationSnapshot(app, {
      machineId: machineB.id,
      projectId: projectB.id,
      workspaceId: workspaceB.id,
      tool: "files:workspace.files",
      view: "workspace",
      surface: {
        contributionQuery: {
          "files.workspace.files--file": "b.ts",
          "files.workspace.files--mode": "preview",
        },
      },
    });

    let toBSettled = false;
    const toB = callAsyncAppMethod(app, "selectMachineWithMemory", machineB);
    void toB.then(() => { toBSettled = true; });
    await vi.waitFor(() => { expect(pendingReads).toHaveLength(1); });
    const contextB = latestFilesContext(contexts, machineB.id);

    expect(toBSettled).toBe(false);
    expect(contextB.navigation?.query).toEqual({ file: "b.ts", mode: "preview" });
    expect(browser.url.searchParams.get("project")).toBe(projectB.id);
    expect(browser.url.searchParams.get("files.workspace.files--file")).toBe("b.ts");
    resolveRead(0);
    await toB;

    expect(appState(app).selectedMachine?.id).toBe(machineB.id);
    expect(runtime.snapshot(contextB)).toMatchObject({
      selectedFilePath: "b.ts",
      selectedFileContent: { path: "b.ts", content: "loaded:b.ts" },
    });
    expect(browser.url.searchParams.get("machine")).toBe(machineB.id);
    expect(browser.url.searchParams.get("files.workspace.files--file")).toBe("b.ts");
    expect(browser.url.searchParams.get("files.workspace.files--mode")).toBe("preview");
    expect(browser.url.searchParams.has("core.workspace.files--file")).toBe(false);

    let toASettled = false;
    const toA = callAsyncAppMethod(app, "selectMachineWithMemory", machineA);
    void toA.then(() => { toASettled = true; });
    await vi.waitFor(() => { expect(pendingReads).toHaveLength(2); });
    const contextA = latestFilesContext(contexts, machineA.id);

    expect(toASettled).toBe(false);
    expect(contextA.navigation?.query).toEqual({ file: "a.ts", mode: "raw" });
    expect(browser.url.searchParams.has("machine")).toBe(false);
    expect(browser.url.searchParams.get("project")).toBe(projectA.id);
    expect(browser.url.searchParams.get("files.workspace.files--file")).toBe("a.ts");
    resolveRead(1);
    await toA;

    expect(appState(app).selectedMachine?.id).toBe(machineA.id);
    expect(runtime.snapshot(contextA)).toMatchObject({
      selectedFilePath: "a.ts",
      selectedFileContent: { path: "a.ts", content: "loaded:a.ts" },
    });
    expect(readFile.mock.calls.map(([path]) => path)).toEqual(["b.ts", "a.ts"]);
    expect(browser.url.searchParams.has("machine")).toBe(false);
    expect(browser.url.searchParams.get("files.workspace.files--file")).toBe("a.ts");
    expect(browser.url.searchParams.get("files.workspace.files--mode")).toBe("raw");
    expect(browser.url.searchParams.has("core.workspace.files--file")).toBe(false);
    expect(browser.pushed).toHaveLength(2);
    // Each destination and its contribution query are published atomically.
    expect(browser.replaced).toEqual([]);
    expect(historyUrl(browser.pushed, 0).searchParams.get("files.workspace.files--file")).toBe("b.ts");
    expect(historyUrl(browser.pushed, 0).searchParams.has("core.workspace.files--file")).toBe(false);
    expect(historyUrl(browser.pushed, 1).searchParams.get("files.workspace.files--file")).toBe("a.ts");
    expect(historyUrl(browser.pushed, 1).searchParams.has("core.workspace.files--file")).toBe(false);
  });

  it("preserves the origin history entry when remembered Files is unavailable", async () => {
    const machineA: Machine = { id: "local", name: "Machine A", kind: "local", createdAt: "now", updatedAt: "now" };
    const machineB: Machine = { id: "remote-b", name: "Machine B", kind: "remote", createdAt: "now", updatedAt: "now" };
    const projectA: Project = { id: "project-a", name: "Project A", path: "/repo-a", createdAt: "now" };
    const projectB: Project = { id: "project-b", name: "Project B", path: "/repo-b", createdAt: "now" };
    const workspaceA: Workspace = { id: "workspace-a", projectId: projectA.id, path: "/repo-a", label: "A", isMain: true, effectiveConfig: {} };
    const workspaceB: Workspace = { id: "workspace-b", projectId: projectB.id, path: "/repo-b", label: "B", isMain: true, effectiveConfig: {} };
    const browser = installBrowserWindow("http://localhost/app?project=project-a&workspace=workspace-a&tool=core%3Aworkspace.terminal&view=workspace");
    const originUrl = browser.url.href;
    const historyLength = window.history.length;
    const app = createDetachedApp();
    if (!Reflect.set(app, "schedulePiWebStatusRefresh", () => undefined)) throw new Error("Could not stub deferred status refresh");
    setAppState(app, {
      ...initialAppState(),
      machines: [machineA, machineB],
      selectedMachine: machineA,
      projects: [projectA],
      selectedProject: projectA,
      workspaces: [workspaceA],
      selectedWorkspace: workspaceA,
      workspaceTool: TERMINAL_PANEL_ID,
      mainView: "workspace",
    });
    await markPluginLoadingReady(app, [machineB.id]);
    stubRouteMachineSelection(app, () => {
      setAppState(app, {
        ...appState(app),
        selectedMachine: machineB,
        projects: [projectB],
        selectedProject: projectB,
        workspaces: [workspaceB],
        selectedWorkspace: workspaceB,
        selectedSession: undefined,
        error: "",
      });
    });
    rememberMachineNavigationSnapshot(app, {
      machineId: machineB.id,
      projectId: projectB.id,
      workspaceId: workspaceB.id,
      tool: "files:workspace.files",
      view: "workspace",
      surface: { contributionQuery: { "files.workspace.files--file": "b.ts" } },
    });

    await callAsyncAppMethod(app, "selectMachineWithMemory", machineB);

    expect(appState(app)).toMatchObject({
      selectedMachine: { id: machineB.id },
      selectedWorkspace: { id: workspaceB.id },
      workspaceTool: "files:workspace.files",
      mainView: "workspace",
    });
    expect(window.history.length).toBe(historyLength + 1);
    expect(browser.pushed).toHaveLength(1);
    expect(browser.replaced).toEqual([]);
    expect(historyUrl(browser.pushed, 0).searchParams.get("files.workspace.files--file")).toBe("b.ts");
    await expectWorkspaceContentError(app, "Workspace panel unavailable: files:workspace.files");
    expect([...browser.pushed, ...browser.replaced].every((href) => new URL(href).searchParams.get("machine") === machineB.id)).toBe(true);
    expect(browser.url.searchParams.get("files.workspace.files--file")).toBe("b.ts");

    window.history.back();
    await vi.waitFor(() => { expect(window.location.href).toBe(originUrl); });
  });

  it("does not publish a missing workspace query under its fallback workspace identity", async () => {
    const machineA: Machine = { id: "local", name: "Machine A", kind: "local", createdAt: "now", updatedAt: "now" };
    const machineB: Machine = { id: "remote-b", name: "Machine B", kind: "remote", createdAt: "now", updatedAt: "now" };
    const projectA: Project = { id: "project-a", name: "Project A", path: "/repo-a", createdAt: "now" };
    const projectB: Project = { id: "project-b", name: "Project B", path: "/repo-b", createdAt: "now" };
    const workspaceA: Workspace = { id: "workspace-a", projectId: projectA.id, path: "/repo-a", label: "A", isMain: true, effectiveConfig: {} };
    const fallbackWorkspace: Workspace = { id: "workspace-fallback", projectId: projectB.id, path: "/repo-b", label: "Fallback", isMain: true, effectiveConfig: {} };
    const browser = installBrowserWindow("http://localhost/app?project=project-a&workspace=workspace-a&tool=core%3Aworkspace.terminal&view=workspace");
    const originUrl = browser.url.href;
    const app = createDetachedApp();
    if (!Reflect.set(app, "schedulePiWebStatusRefresh", () => undefined)) throw new Error("Could not stub deferred status refresh");
    setAppState(app, {
      ...initialAppState(),
      machines: [machineA, machineB],
      selectedMachine: machineA,
      projects: [projectA],
      selectedProject: projectA,
      workspaces: [workspaceA],
      selectedWorkspace: workspaceA,
      workspaceTool: TERMINAL_PANEL_ID,
      mainView: "workspace",
    });
    await markPluginLoadingReady(app, [machineB.id]);
    stubRouteMachineSelection(app, () => {
      setAppState(app, {
        ...appState(app),
        selectedMachine: machineB,
        projects: [projectB],
        selectedProject: undefined,
        workspaces: [],
        selectedWorkspace: undefined,
        selectedSession: undefined,
        error: "",
      });
    });
    stubWorkspaceProjectSelection(app, () => {
      setAppState(app, {
        ...appState(app),
        selectedProject: projectB,
        workspaces: [fallbackWorkspace],
        selectedWorkspace: fallbackWorkspace,
        error: "",
      });
    });
    rememberMachineNavigationSnapshot(app, {
      machineId: machineB.id,
      projectId: projectB.id,
      workspaceId: "workspace-missing",
      tool: "files:workspace.files",
      view: "workspace",
      surface: { contributionQuery: { "files.workspace.files--file": "missing.ts" } },
    });

    await callAsyncAppMethod(app, "selectMachineWithMemory", machineB);

    expect(appState(app).selectedWorkspace?.id).toBe(fallbackWorkspace.id);
    expect(browser.url.searchParams.get("machine")).toBe(machineB.id);
    expect(browser.url.searchParams.get("workspace")).toBe(fallbackWorkspace.id);
    expect(browser.url.searchParams.has("files.workspace.files--file")).toBe(false);
    expect([...browser.pushed, ...browser.replaced].some((href) => {
      const url = new URL(href);
      return url.searchParams.get("workspace") === fallbackWorkspace.id
        && url.searchParams.has("files.workspace.files--file");
    })).toBe(false);

    window.history.back();
    await vi.waitFor(() => { expect(window.location.href).toBe(originUrl); });
  });

  it("keeps load-error preservation on the remembered identity without replacing its origin", async () => {
    const machineA: Machine = { id: "local", name: "Machine A", kind: "local", createdAt: "now", updatedAt: "now" };
    const machineB: Machine = { id: "remote-b", name: "Machine B", kind: "remote", createdAt: "now", updatedAt: "now" };
    const projectA: Project = { id: "project-a", name: "Project A", path: "/repo-a", createdAt: "now" };
    const fallbackProject: Project = { id: "project-fallback", name: "Fallback", path: "/fallback", createdAt: "now" };
    const workspaceA: Workspace = { id: "workspace-a", projectId: projectA.id, path: "/repo-a", label: "A", isMain: true, effectiveConfig: {} };
    const fallbackWorkspace: Workspace = { id: "workspace-fallback", projectId: fallbackProject.id, path: "/fallback", label: "Fallback", isMain: true, effectiveConfig: {} };
    const browser = installBrowserWindow("http://localhost/app?project=project-a&workspace=workspace-a&tool=core%3Aworkspace.terminal&view=workspace");
    const originUrl = browser.url.href;
    const app = createDetachedApp();
    if (!Reflect.set(app, "schedulePiWebStatusRefresh", () => undefined)) throw new Error("Could not stub deferred status refresh");
    setAppState(app, {
      ...initialAppState(),
      machines: [machineA, machineB],
      selectedMachine: machineA,
      projects: [projectA],
      selectedProject: projectA,
      workspaces: [workspaceA],
      selectedWorkspace: workspaceA,
      workspaceTool: TERMINAL_PANEL_ID,
      mainView: "workspace",
    });
    await markPluginLoadingReady(app, [machineB.id]);
    stubRouteMachineSelection(app, () => {
      setAppState(app, {
        ...appState(app),
        selectedMachine: machineB,
        projects: [fallbackProject],
        selectedProject: fallbackProject,
        workspaces: [fallbackWorkspace],
        selectedWorkspace: fallbackWorkspace,
        selectedSession: undefined,
        error: "Failed to load the remembered project",
      });
    });
    rememberMachineNavigationSnapshot(app, {
      machineId: machineB.id,
      projectId: "project-missing",
      workspaceId: "workspace-missing",
      tool: "files:workspace.files",
      view: "workspace",
      surface: { contributionQuery: { "files.workspace.files--file": "missing.ts" } },
    });

    await callAsyncAppMethod(app, "selectMachineWithMemory", machineB);

    expect(browser.pushed).toHaveLength(1);
    expect(browser.replaced).toEqual([]);
    expect(historyUrl(browser.pushed, 0).searchParams.get("files.workspace.files--file")).toBe("missing.ts");
    expect(browser.url.searchParams.get("project")).toBe("project-missing");
    expect(browser.url.searchParams.get("workspace")).toBe("workspace-missing");
    expect(browser.url.searchParams.get("files.workspace.files--file")).toBe("missing.ts");
    expect([...browser.pushed, ...browser.replaced].some((href) => {
      const url = new URL(href);
      return url.searchParams.get("workspace") === fallbackWorkspace.id
        && url.searchParams.has("files.workspace.files--file");
    })).toBe(false);

    window.history.back();
    await vi.waitFor(() => { expect(window.location.href).toBe(originUrl); });
  });

  it("waits for gateway contributions before choosing the first default workspace panel", async () => {
    const app = createApp();
    const previous = initialAppState();
    const next = { ...previous, selectedProject: project, selectedWorkspace: workspace, workspaces: [workspace] };
    if (!Reflect.set(app, "gatewayPluginLoadPromise", new Promise<void>(() => undefined))) throw new Error("Could not mark gateway plugins loading");
    if (!Reflect.set(app, "gatewayPluginLoadAttemptComplete", false)) throw new Error("Could not mark gateway plugin loading incomplete");
    if (!Reflect.set(app, "refreshWorkspaceDeletionRuns", () => Promise.resolve())) throw new Error("Could not stub workspace deletion refresh");
    setAppState(app, next);

    callAppMethod(app, "handleWorkspaceChange", previous, next);
    expect(appState(app).workspaceTool).toBeUndefined();

    await installTestTerminalComposition(app, "local");
    await appPluginRegistry(app).register({
      id: "first",
      plugin: {
        apiVersion: 4,
        name: "First panel",
        activate: ({ html }) => ({
          contributions: { workspacePanels: [{ id: "workspace.first", title: "First", order: 10, render: () => html`<p>First</p>` }] },
        }),
      },
    });
    callAppMethod(app, "reconcileWorkspacePanelSelection");

    expect(appState(app).workspaceTool).toBe("first:workspace.first");
    expect(appState(app).mainView).toBe("chat");
  });

  it.each([1440, 1000, 760])("keeps a known unavailable panel destination without view fallback at width %i", async (width) => {
    const browser = installBrowserWindow("http://localhost/app?project=project-1&workspace=workspace-1&tool=core%3Aworkspace.files&view=workspace");
    const app = createDetachedApp();
    setAppState(app, {
      ...initialAppState(),
      selectedProject: project,
      selectedWorkspace: workspace,
      workspaces: [workspace],
      workspaceTool: "core:workspace.files",
      mainView: "workspace",
    });
    const shell: unknown = Reflect.get(app, "appShell");
    if (!(shell instanceof AppShellController)) throw new Error("App shell unavailable");
    shell.isMobileNavigationLayout = width <= 760;
    expect(callAppMethod(app, "effectiveMainView")).toBe("workspace");
    expect(callAppMethod(app, "unknownRouteView")).toBeUndefined();
    expect(appPluginRegistry(app).getWorkspacePanels().some(({ id }) => id === "core:workspace.files")).toBe(false);
    await markPluginLoadingReady(app);

    await callAsyncAppMethod(app, "finishWorkspaceRouteRestore", { contributionQuery: {} }, {
      updateUrl: false,
      urlPublication: "current-url",
      unavailableToolRoute: false,
      unavailablePanelViewRoute: false,
      requestedTool: "core:workspace.files",
    });

    expect(appState(app)).toMatchObject({
      workspaceTool: "core:workspace.files",
      mainView: "workspace",
    });
    await expectWorkspaceContentError(app, "Workspace panel unavailable: core:workspace.files");
    expect(browser.url.searchParams.get("tool")).toBe("core:workspace.files");
    expect(browser.url.searchParams.get("view")).toBe("workspace");
    expect(browser.replaced).toEqual([]);
    expect(callAppMethod(app, "visibleBrowserErrorsForCurrentRoute", appState(app))).toEqual([]);
    expect(appState(app).browserErrors).toEqual({});
    expect(mobileTabIds(app)).toEqual(["navigation", "chat", TERMINAL_PANEL_ID]);

    setAppState(app, {
      ...appState(app),
      workspaceTool: "missing:workspace.panel",
      mainView: "chat",
    });
    callAppMethod(app, "reconcileWorkspacePanelSelection");

    expect(appState(app).workspaceTool).toBe("core:workspace.files");
    expect(appState(app).mainView).toBe("chat");
  });

  it("preserves an unresolved panel deep link after plugin loading completes", async () => {
    const browser = installBrowserWindow("http://localhost/app?project=project-1&workspace=workspace-1&tool=missing&view=missing");
    const app = createDetachedApp();
    setAppState(app, {
      ...initialAppState(),
      selectedProject: project,
      selectedWorkspace: workspace,
      workspaces: [workspace],
      workspaceTool: TERMINAL_PANEL_ID,
      mainView: "chat",
    });
    await markPluginLoadingReady(app);

    await callAsyncAppMethod(app, "restoreRouteFor", {
      machineId: undefined,
      projectId: "project-1",
      workspaceId: "workspace-1",
      sessionId: undefined,
      tool: "missing",
      view: "missing",
    }, false, { contributionQuery: {} });
    expect(callAppMethod(app, "effectiveMainView")).toBe("chat");
    await expectWorkspaceContentError(app, "Workspace panel unavailable: missing");
    expect(browser.url.searchParams.get("tool")).toBe("missing");
    expect(browser.url.searchParams.get("view")).toBe("missing");
    expect(browser.replaced).toEqual([]);
    expect(callAppMethod(app, "visibleBrowserErrorsForCurrentRoute", appState(app))).toEqual([]);
    expect(appState(app).browserErrors).toEqual({});
  });

  it("treats an old Notices history entry as unavailable after conditions clear without rewriting history", async () => {
    const browser = installBrowserWindow("http://localhost/app?project=project-1&workspace=workspace-1&view=chat&step=origin");
    const app = createDetachedApp();
    const selectedSession = runtimeRecoverySession(workspace);
    const status: NonNullable<AppState["status"]> = {
      sessionId: selectedSession.id, isStreaming: false, isCompacting: false, isBashRunning: false,
      pendingMessageCount: 0, queuedMessages: [], cost: 0,
      tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      warnings: [{ severity: "warning", message: "Persistent condition" }],
    };
    setAppState(app, { ...initialAppState(), selectedProject: project, selectedWorkspace: workspace, workspaces: [workspace], selectedSession, status, mainView: "chat" });
    await markPluginLoadingReady(app);
    expect(callAppMethod(app, "visibleWorkspacePanels")).toEqual(expect.arrayContaining([expect.objectContaining({ id: "core:notices" })]));
    window.history.pushState({}, "", "?project=project-1&workspace=workspace-1&tool=core%3Anotices&view=workspace&step=notices");
    window.history.pushState({}, "", "?project=project-1&workspace=workspace-1&view=chat&step=later");
    setAppState(app, { ...appState(app), status: { ...status, warnings: [] } });
    browser.pushed.splice(0); browser.replaced.splice(0);
    window.history.back();
    await vi.waitFor(() => { expect(browser.url.searchParams.get("step")).toBe("notices"); });
    callAppMethod(app, "onPopState");
    await vi.waitFor(() => { expect(appState(app).mainView).toBe("workspace"); });
    expect(callAppMethod(app, "availableWorkspacePanelId", "core:notices")).toBeUndefined();
    expect(callAppMethod(app, "workspaceContentError")).not.toBe("");
    expect(browser.url.searchParams.get("tool")).toBe("core:notices");
    expect(browser.pushed).toHaveLength(0); expect(browser.replaced).toHaveLength(0);
    window.history.back();
    await vi.waitFor(() => { expect(browser.url.searchParams.get("step")).toBe("origin"); });
  });

  it("preserves an unavailable panel on popstate and the adjacent history entries", async () => {
    const browser = installBrowserWindow("http://localhost/app?project=project-1&workspace=workspace-1&tool=core%3Aworkspace.terminal&view=workspace&step=origin");
    const app = createDetachedApp();
    setAppState(app, {
      ...initialAppState(),
      selectedProject: project,
      selectedWorkspace: workspace,
      workspaces: [workspace],
      workspaceTool: TERMINAL_PANEL_ID,
      mainView: "workspace",
    });
    await markPluginLoadingReady(app);
    window.history.pushState({}, "", "?project=project-1&workspace=workspace-1&tool=missing%3Aworkspace.panel&view=workspace&step=unavailable");
    window.history.pushState({}, "", "?project=project-1&workspace=workspace-1&tool=core%3Aworkspace.terminal&view=workspace&step=later");
    browser.pushed.splice(0);
    browser.replaced.splice(0);

    window.history.back();
    await vi.waitFor(() => { expect(browser.url.searchParams.get("step")).toBe("unavailable"); });
    callAppMethod(app, "onPopState");
    await vi.waitFor(() => {
      expect(appState(app).mainView).toBe("workspace");
    });

    await expectWorkspaceContentError(app, "Workspace panel unavailable: missing:workspace.panel");
    expect(appState(app).browserErrors).toEqual({});
    expect(appState(app).mainView).toBe("workspace");
    expect(browser.pushed).toHaveLength(0);
    expect(browser.url.searchParams.get("tool")).toBe("missing:workspace.panel");
    expect(browser.url.searchParams.get("view")).toBe("workspace");
    expect(browser.replaced).toHaveLength(0);
    expect(browser.url.searchParams.get("step")).toBe("unavailable");
    window.history.back();
    await vi.waitFor(() => { expect(browser.url.searchParams.get("step")).toBe("origin"); });
  });

  it.each([false, true])("preserves actual Files loading failures without overwriting unrelated notifications (existing: %s)", async (existingNotification) => {
    const browser = installBrowserWindow("http://localhost/app?project=project-1&workspace=workspace-1&tool=core%3Aworkspace.files&view=workspace");
    const app = createDetachedApp();
    stubPluginLoadRendering(app);
    setAppState(app, {
      ...initialAppState(),
      selectedProject: project,
      selectedWorkspace: workspace,
      workspaces: [workspace],
      workspaceTool: "core:workspace.files",
      mainView: "workspace",
    });
    const failure = new Error("Files module unavailable");
    vi.mocked(loadExternalPlugins).mockResolvedValue({
      terminalMode: "required",
      declarations: [
        { id: "pi-web.terminal", machineSpecific: true },
        { id: "files", machineSpecific: false },
      ],
      registrations: [{
        id: "pi-web.terminal",
        machineSpecific: true,
        backendRevision: "terminal-r1",
        pairedRequestVersion: 1,
        pairedChannelVersion: 1,
        plugin: requiredTerminalPlugin(),
      }],
      failures: [{ entry: manifestEntry("files"), error: failure }],
    });
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    await ensureGatewayPluginsLoaded(app);

    expect(appState(app)).toMatchObject({
      workspaceTool: "core:workspace.files",
      mainView: "workspace",
    });
    const scope = workspaceBrowserErrorScope("local", project.id, workspace.id);
    const key = browserErrorScopeKey(scope);
    if (existingNotification) {
      setAppState(app, { ...appState(app), browserErrors: { [key]: { scope, message: "Unrelated operation failed" } } });
    }
    await callAsyncAppMethod(app, "finishWorkspaceRouteRestore", { contributionQuery: {} }, {
      updateUrl: false, urlPublication: "current-url",
      unavailableToolRoute: false, unavailablePanelViewRoute: false,
      requestedTool: "core:workspace.files",
    });
    await expectWorkspaceContentError(app, "Files module unavailable");
    const expectedErrors = {
      [key]: { scope, message: existingNotification ? "Unrelated operation failed" : "Files module unavailable" },
    };
    expect(appState(app).browserErrors).toEqual(expectedErrors);
    expect(browser.url.searchParams.get("tool")).toBe("core:workspace.files");
    expect(browser.url.searchParams.get("view")).toBe("workspace");
    expect(browser.replaced).toEqual([]);
    expect(mobileTabIds(app)).toEqual(["navigation", "chat", TERMINAL_PANEL_ID]);
    expect(workspacePanelContextFromApp(app).files.capabilityVersion).toBe(1);
    expect(warning).toHaveBeenCalledWith(
      "Failed to load PI WEB plugin files (./files/plugin.js)",
      failure,
    );
    callAppMethod(app, "openWorkspaceTool", TERMINAL_PANEL_ID);
    expect(callAppMethod(app, "workspaceContentError")).toBe("");
    expect(appState(app).browserErrors).toEqual(expectedErrors);
  });

  it("does not let a stale plugin refresh replace a newer view URL", async () => {
    const browser = installBrowserWindow("http://localhost/app?project=project-1&workspace=workspace-1&view=chat");
    const app = createDetachedApp();
    setAppState(app, {
      ...initialAppState(),
      selectedProject: project,
      selectedWorkspace: workspace,
      workspaces: [workspace],
      workspaceTool: "core:workspace.terminal",
      mainView: "chat",
    });
    let resolveLoad!: (result: Awaited<ReturnType<typeof loadExternalPlugins>>) => void;
    const load = new Promise<Awaited<ReturnType<typeof loadExternalPlugins>>>((resolve) => { resolveLoad = resolve; });
    const refresh = callAppMethod(app, "registerExternalPlugins", "stale plugin", () => load);
    browser.navigate("http://localhost/app?project=project-1&workspace=workspace-1&tool=core%3Aworkspace.terminal&view=workspace");
    resolveLoad({ terminalMode: "recovery-disabled", declarations: [{ id: "stale", machineSpecific: false }], registrations: [{ id: "stale", machineSpecific: false, plugin: emptyPlugin("Stale") }], failures: [] });
    await refresh;

    expect(browser.url.searchParams.get("view")).toBe("workspace");
  });

  describe.each(["rejection", "required-terminal", "capability"] as const)("plugin load %s ownership", (failureKind) => {
    it.each(["current", "tool", "view", "query"] as const)("preserves failure reporting for a %s destination", async (navigation) => {
      const machine = failureKind === "capability" ? remoteMachine : undefined;
      const initialUrl = new URL("http://localhost/app?project=project-1&workspace=workspace-1");
      if (machine !== undefined) initialUrl.searchParams.set("machine", machine.id);
      initialUrl.searchParams.set("tool", TERMINAL_PANEL_ID);
      initialUrl.searchParams.set("view", "workspace");
      const browser = installBrowserWindow(initialUrl.href);
      const app = createDetachedApp();
      stubPluginLoadRendering(app);
      const state: ReturnType<typeof initialAppState> = {
        ...initialAppState(),
        selectedMachine: machine,
        selectedProject: project,
        selectedWorkspace: workspace,
        workspaces: [workspace],
        workspaceTool: TERMINAL_PANEL_ID,
        mainView: "workspace",
        machineRuntimes: machine === undefined ? {} : {
          [machine.id]: { machineId: machine.id, ok: true, checkedAt: "now", capabilities: [] },
        },
      };
      setAppState(app, state);
      const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      let finish!: () => void;
      let pending: unknown;
      if (machine !== undefined) {
        const gateway = new Promise<void>((resolve) => { finish = resolve; });
        Reflect.set(app, "gatewayPluginLoadPromise", gateway);
        pending = callAppMethod(app, "loadPluginsForMachine", machine);
      } else {
        const load = new Promise<Awaited<ReturnType<typeof loadExternalPlugins>>>((resolve, reject) => {
          finish = () => {
            if (failureKind === "rejection") reject(new Error("module unavailable"));
            else resolve({
              terminalMode: "required",
              declarations: [{ id: "pi-web.terminal", machineSpecific: true }],
              registrations: [],
              failures: [{ entry: manifestEntry("pi-web.terminal"), error: new Error("module unavailable") }],
            });
          };
        });
        pending = callAppMethod(app, "registerExternalPlugins", "test plugins", () => load);
      }
      const destination = new URL(initialUrl);
      if (navigation === "tool") destination.searchParams.set("tool", "new:panel");
      if (navigation === "view") destination.searchParams.set("view", "chat");
      if (navigation === "query") destination.searchParams.set("terminal", "new-terminal");
      browser.navigate(destination.href);
      const destinationUrl = browser.url.href;
      const selectedSurface: Pick<ReturnType<typeof initialAppState>, "workspaceTool" | "mainView"> = {
        workspaceTool: navigation === "tool" ? "new:panel" : TERMINAL_PANEL_ID,
        mainView: navigation === "view" ? "chat" : "workspace",
      };
      setAppState(app, { ...state, ...selectedSurface });
      finish();
      await pending;

      expect(warning).toHaveBeenCalled();
      expect(displayedError(app)).toContain(machine === undefined ? "module unavailable" : "plugin lifecycle capability");
      if (navigation === "current") {
        expect(appState(app).mainView).toBe("workspace");
        await expectWorkspaceContentError(app, machine === undefined ? "module unavailable" : "plugin lifecycle capability");
        expect(browser.url.href).toBe(destinationUrl);
      } else {
        expect(browser.url.href).toBe(destinationUrl);
        expect(appState(app)).toMatchObject(selectedSurface);
      }
    });
  });

  it("keeps successful registrations while making an incomplete gateway load retryable", async () => {
    const app = createApp();
    stubPluginLoadRendering(app);
    const stableEntry = manifestEntry("stable");
    const retryEntry = manifestEntry("retry");
    const stablePlugin = pluginWithAction("Stable", "act");
    const retryPlugin = pluginWithAction("Retry", "act");
    const transientFailure = new Error("temporary module failure");
    let attempt = 0;
    vi.mocked(loadExternalPlugins).mockImplementation((_manifestUrl, options = {}) => {
      attempt += 1;
      if (attempt === 1) {
        return Promise.resolve({
          terminalMode: "recovery-disabled",
          declarations: [{ id: "stable", machineSpecific: false }, { id: "retry", machineSpecific: false }],
          registrations: [{ id: "stable", machineSpecific: false, plugin: stablePlugin }],
          failures: [{ entry: retryEntry, error: transientFailure }],
        });
      }
      expect(options.shouldLoadPlugin?.(stableEntry)).toBe(false);
      return Promise.resolve({
        terminalMode: "recovery-disabled",
        declarations: [{ id: "retry", machineSpecific: false }],
        registrations: [{ id: "retry", machineSpecific: false, plugin: retryPlugin }],
        failures: [],
      });
    });
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    await ensureGatewayPluginsLoaded(app);

    expect(appPluginRegistry(app).hasPlugin("stable")).toBe(true);
    expect(appPluginRegistry(app).hasPlugin("retry")).toBe(false);
    expect(callAppMethod(app, "getDefaultActions")).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "stable:act" }),
    ]));
    expect(Reflect.get(app, "gatewayPluginLoadPromise")).toBeUndefined();

    await ensureGatewayPluginsLoaded(app);

    expect(loadExternalPlugins).toHaveBeenCalledTimes(2);
    expect(appPluginRegistry(app).hasPlugin("stable")).toBe(true);
    expect(appPluginRegistry(app).hasPlugin("retry")).toBe(true);
    expect(callAppMethod(app, "getDefaultActions")).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "stable:act" }),
      expect.objectContaining({ id: "retry:act" }),
    ]));
    expect(warning).toHaveBeenCalledWith(
      "Failed to load PI WEB plugin retry (./retry/plugin.js)",
      transientFailure,
    );
  });

  it("keeps the panel during workspace removal and opens the command workspace only on request", async () => {
    const target: Workspace = { ...workspace, id: "feature", label: "feature", path: "/repo-feature", isMain: false, removal: {
      actionLabel: "Delete workspace", confirmation: "Delete feature?", precondition: "v1.token",
    } };
    const running: TerminalCommandRun = {
      id: "removal", origin: "core", projectId: project.id, workspaceId: workspace.id,
      terminalId: "removal-output", title: "Remove feature", command: "true", status: "running", createdAt: "now",
      metadata: { "pi.operation": "workspace.delete", "target.workspaceId": target.id },
    };
    const failed: TerminalCommandRun = { ...running, status: "failed", exitCode: 1 };
    const app = createApp();
    setAppState(app, {
      ...initialAppState(), selectedProject: project, selectedWorkspace: target, workspaces: [workspace, target],
      mainView: "workspace", workspaceTool: "pi-web.files:workspace.files",
    });
    await markPluginLoadingReady(app);
    vi.stubGlobal("confirm", () => true);
    vi.spyOn(workspacesApi, "deleteWorkspace").mockResolvedValue(running);
    const open = vi.fn();
    const createWorkspaceTerminal = vi.fn<RequiredTerminalBrowserFacadeV1["createWorkspaceTerminal"]>(() => ({
      open, runCommand: () => Promise.reject(new Error("Unexpected command")),
    }));
    replaceTestTerminalFacade(app, {
      ...testTerminalFacade(), parseCommandRun: () => running,
      listCommandRuns: () => Promise.resolve([failed]), createWorkspaceTerminal,
    });
    const previousUrl = window.location.href;

    await callAsyncAppMethod(app, "deleteWorkspace", target);

    expect(appState(app).workspaceDeletionRuns[target.id]).toEqual(running);
    expect(createWorkspaceTerminal).not.toHaveBeenCalled();
    expect(window.location.href).toBe(previousUrl);

    await callAsyncAppMethod(app, "refreshWorkspaceDeletionRuns");
    // Another discovery (for example, reconnect) must still offer the failed run's output.
    await callAsyncAppMethod(app, "refreshWorkspaceDeletionRuns");
    expect(appState(app)).toMatchObject({ selectedWorkspace: target, workspaceTool: "pi-web.files:workspace.files" });
    expect(appState(app).workspaceDeletionRuns[target.id]).toEqual(failed);
    expect(Reflect.get(app, "workspaceDeletionPollTimer")).toBeUndefined();

    await callAsyncAppMethod(app, "viewWorkspaceRemovalOutput", target);
    expect(createWorkspaceTerminal).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ workspace }));
    expect(open).toHaveBeenCalledExactlyOnceWith({ terminalId: running.terminalId });
  });

  it("completes workspace-removal polling when the deleted target no longer resolves", async () => {
    const commandWorkspace: Workspace = { ...workspace, id: "workspace-command", path: "/repo", label: "main", isMain: true };
    const targetWorkspace: Workspace = { ...workspace, id: "workspace-target", path: "/repo-target", label: "target", isMain: false };
    const runningRun = {
      id: "deletion-run",
      origin: "core",
      projectId: project.id,
      workspaceId: commandWorkspace.id,
      terminalId: "deletion-terminal",
      title: "Remove target",
      command: "remove-target",
      status: "running" as const,
      createdAt: "now",
      metadata: { "pi.operation": "workspace.delete", "target.workspaceId": targetWorkspace.id },
    };
    const completedRun = { ...runningRun, status: "succeeded" as const, exitCode: 0, completedAt: "later" };
    const app = createApp();
    setAppState(app, {
      ...initialAppState(),
      selectedProject: project,
      selectedWorkspace: commandWorkspace,
      workspaces: [commandWorkspace, targetWorkspace],
      workspaceDeletionRuns: { [targetWorkspace.id]: runningRun },
    });
    await markPluginLoadingReady(app);
    const compositions: unknown = Reflect.get(app, "requiredTerminalByMachine");
    if (!(compositions instanceof Map)) throw new Error("PiWebApp required Terminal composition map was unavailable");
    const composition: unknown = compositions.get("local");
    if (!isRequiredTerminalComposition(composition)) throw new Error("Local Terminal composition was unavailable");
    compositions.set("local", { ...composition, facade: new TerminalFacade() });
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes(`/workspaces/${targetWorkspace.id}/`)) {
        return Promise.resolve(new Response(JSON.stringify({ error: "Workspace not found" }), { status: 404, headers: { "content-type": "application/json" } }));
      }
      return Promise.resolve(new Response(JSON.stringify([completedRun]), { status: 200, headers: { "content-type": "application/json" } }));
    }));
    const workspaceController: unknown = Reflect.get(app, "workspaces");
    if (typeof workspaceController !== "object" || workspaceController === null) throw new Error("Workspace controller was unavailable");
    const refreshAfterDeleted = vi.fn<(
      projectId: string,
      workspaceId: string,
      machineId?: string,
      options?: { signal?: AbortSignal; isCurrent?: () => boolean },
    ) => Promise<void>>().mockResolvedValue(undefined);
    if (!Reflect.set(workspaceController, "refreshAfterWorkspaceDeleted", refreshAfterDeleted)) throw new Error("Could not observe deletion completion refresh");
    vi.spyOn(console, "warn").mockImplementation(() => undefined);

    await callAsyncAppMethod(app, "refreshWorkspaceDeletionRuns");

    expect(refreshAfterDeleted).toHaveBeenCalledOnce();
    const reconciliationOptions = refreshAfterDeleted.mock.calls[0]?.[3];
    expect(refreshAfterDeleted.mock.calls[0]?.slice(0, 3)).toEqual([project.id, targetWorkspace.id, "local"]);
    expect(reconciliationOptions?.signal).toBeInstanceOf(AbortSignal);
    expect(reconciliationOptions?.isCurrent).toBeTypeOf("function");
    expect(appState(app).workspaceDeletionRuns[targetWorkspace.id]).toBeUndefined();
    expect(Reflect.get(app, "workspaceDeletionPollTimer")).toBeUndefined();
  });

  it.each(["new run with empty response", "updated run with stale response", "newer run for same target"] as const)(
    "retains workspace deletion progress during polling: %s",
    async (scenario) => {
      const targetWorkspaceId = "workspace-target";
      const queuedRun: TerminalCommandRun = {
        id: "deletion-run",
        origin: "core",
        projectId: project.id,
        workspaceId: workspace.id,
        terminalId: "deletion-terminal",
        title: "Remove target",
        command: "remove-target",
        status: "queued",
        createdAt: "2026-01-01T00:00:00.000Z",
        metadata: { "pi.operation": "workspace.delete", "target.workspaceId": targetWorkspaceId },
      };
      const runningRun: TerminalCommandRun = {
        ...queuedRun,
        status: "running",
        ...(scenario === "newer run for same target"
          ? { id: "newer-deletion-run", createdAt: "2026-01-01T00:01:00.000Z" }
          : {}),
      };
      const app = createApp();
      setAppState(app, {
        ...initialAppState(),
        selectedProject: project,
        selectedWorkspace: workspace,
        workspaces: [workspace],
        workspaceDeletionRuns: scenario === "new run with empty response" ? {} : { [targetWorkspaceId]: queuedRun },
      });
      await markPluginLoadingReady(app);
      const queryResult = deferredValue<TerminalCommandRun[]>();
      const listCommandRuns = vi.fn<RequiredTerminalBrowserFacadeV1["listCommandRuns"]>(() => queryResult.promise);
      replaceTestTerminalFacade(app, { ...testTerminalFacade(), listCommandRuns });

      const refreshing = callAsyncAppMethod(app, "refreshWorkspaceDeletionRuns");
      expect(listCommandRuns).toHaveBeenCalledOnce();
      expect(callAppMethod(app, "recordWorkspaceDeletionRun", runningRun, "local")).toBe(true);
      queryResult.resolve(scenario === "new run with empty response" ? [] : [queuedRun]);
      await refreshing;

      expect(appState(app).workspaceDeletionRuns).toEqual({ [targetWorkspaceId]: runningRun });
      expect(Reflect.get(app, "workspaceDeletionPollTimer")).toBeDefined();
    },
  );

  it("aborts an old project deletion refresh and lets the new scope refresh immediately", async () => {
    const otherProject: Project = { id: "project-2", name: "Other", path: "/other", createdAt: "now" };
    const otherWorkspace: Workspace = { ...workspace, id: "workspace-2", projectId: otherProject.id, path: "/other", label: "other" };
    const app = createApp();
    setAppState(app, {
      ...initialAppState(),
      projects: [project, otherProject],
      selectedProject: project,
      selectedWorkspace: workspace,
      workspaces: [workspace],
    });
    await markPluginLoadingReady(app);
    const oldRefresh = deferredValue<TerminalCommandRun[]>();
    const signals: (AbortSignal | undefined)[] = [];
    let requestCount = 0;
    const listCommandRuns = vi.fn<RequiredTerminalBrowserFacadeV1["listCommandRuns"]>((query) => {
      signals.push(query.signal);
      requestCount += 1;
      return requestCount === 1 ? oldRefresh.promise : Promise.resolve([]);
    });
    replaceTestTerminalFacade(app, { ...testTerminalFacade(), listCommandRuns });

    const firstRefresh = callAsyncAppMethod(app, "refreshWorkspaceDeletionRuns");
    await vi.waitFor(() => { expect(listCommandRuns).toHaveBeenCalledOnce(); });
    callAppMethod(app, "setState", {
      selectedProject: otherProject,
      selectedWorkspace: otherWorkspace,
      workspaces: [otherWorkspace],
    });

    expect(signals[0]?.aborted).toBe(true);
    await vi.waitFor(() => { expect(listCommandRuns).toHaveBeenCalledTimes(2); });
    oldRefresh.resolve([{
      id: "stale-run",
      origin: "core",
      projectId: project.id,
      workspaceId: workspace.id,
      terminalId: "stale-terminal",
      title: "Stale",
      command: "true",
      status: "running",
      createdAt: "now",
      metadata: { "pi.operation": "workspace.delete", "target.workspaceId": "stale-target" },
    }]);
    await firstRefresh;

    expect(appState(app).selectedProject?.id).toBe(otherProject.id);
    expect(appState(app).workspaceDeletionRuns).toEqual({});
  });

  it("fences a deferred deletion reconciliation across cancellation and an A-to-B-to-A scope return", async () => {
    const otherProject: Project = { id: "project-2", name: "Other", path: "/other", createdAt: "now" };
    const targetWorkspace: Workspace = { ...workspace, id: "workspace-target", path: "/repo-target", label: "target", isMain: false };
    const fallbackWorkspace: Workspace = { ...workspace, id: "workspace-main", path: "/repo", label: "main", isMain: true };
    const otherWorkspace: Workspace = { ...workspace, id: "workspace-other", projectId: otherProject.id, path: "/other", label: "other", isMain: true };
    const completedRun: TerminalCommandRun = {
      id: "completed-run",
      origin: "core",
      projectId: project.id,
      workspaceId: fallbackWorkspace.id,
      terminalId: "completed-terminal",
      title: "Remove target",
      command: "true",
      status: "succeeded",
      exitCode: 0,
      createdAt: "now",
      completedAt: "later",
      metadata: { "pi.operation": "workspace.delete", "target.workspaceId": targetWorkspace.id },
    };
    const app = createApp();
    setAppState(app, {
      ...initialAppState(),
      projects: [project, otherProject],
      selectedProject: project,
      selectedWorkspace: targetWorkspace,
      workspaces: [targetWorkspace],
      workspaceDeletionRuns: { [targetWorkspace.id]: completedRun },
    });
    await markPluginLoadingReady(app);
    const workspaceController: unknown = Reflect.get(app, "workspaces");
    if (typeof workspaceController !== "object" || workspaceController === null) throw new Error("Workspace controller was unavailable");
    const controllerApi: unknown = Reflect.get(workspaceController, "api");
    if (typeof controllerApi !== "object" || controllerApi === null) throw new Error("Workspace controller API was unavailable");
    const pendingWorkspaces = deferredValue<Workspace[]>();
    let reconciliationOptions: { signal?: AbortSignal; isCurrent?: () => boolean } | undefined;
    const loadWorkspaces = vi.fn((_projectId: string, _machineId?: string, options?: { signal?: AbortSignal }) => {
      reconciliationOptions = options;
      return pendingWorkspaces.promise;
    });
    const loadSessions = vi.fn(() => Promise.resolve([]));
    if (!Reflect.set(workspaceController, "api", { ...controllerApi, workspaceResolution: workspaceResolutionLoader(loadWorkspaces), sessions: loadSessions })) {
      throw new Error("Could not control workspace reconciliation requests");
    }

    const refreshing = callAsyncAppMethod(app, "refreshWorkspaceDeletionRuns");
    await vi.waitFor(() => { expect(loadWorkspaces).toHaveBeenCalledOnce(); });
    callAppMethod(app, "setState", { selectedProject: otherProject, selectedWorkspace: otherWorkspace, workspaces: [otherWorkspace] });
    callAppMethod(app, "setState", { selectedProject: project, selectedWorkspace: targetWorkspace, workspaces: [targetWorkspace] });
    pendingWorkspaces.resolve([fallbackWorkspace]);
    await refreshing;

    expect(reconciliationOptions?.signal?.aborted).toBe(true);
    expect(appState(app).selectedProject).toBe(project);
    expect(appState(app).selectedWorkspace).toBe(targetWorkspace);
    expect(appState(app).workspaces).toEqual([targetWorkspace]);
    expect(loadSessions).not.toHaveBeenCalled();
  });

  it("retries successful deletion reconciliation before marking the run handled", async () => {
    vi.useFakeTimers();
    const completedRun: TerminalCommandRun = {
      id: "completed-run",
      origin: "core",
      projectId: project.id,
      workspaceId: workspace.id,
      terminalId: "completed-terminal",
      title: "Remove target",
      command: "true",
      status: "succeeded",
      exitCode: 0,
      createdAt: "now",
      completedAt: "later",
      metadata: { "pi.operation": "workspace.delete", "target.workspaceId": "target-workspace" },
    };
    const app = createApp();
    setAppState(app, {
      ...initialAppState(),
      selectedProject: project,
      selectedWorkspace: workspace,
      workspaces: [workspace],
      workspaceDeletionRuns: { "target-workspace": completedRun },
    });
    await markPluginLoadingReady(app);
    const workspaceController: unknown = Reflect.get(app, "workspaces");
    if (typeof workspaceController !== "object" || workspaceController === null) throw new Error("Workspace controller was unavailable");
    const refreshAfterDeleted = vi.fn()
      .mockRejectedValueOnce(new Error("topology unavailable"))
      .mockResolvedValueOnce(undefined);
    if (!Reflect.set(workspaceController, "refreshAfterWorkspaceDeleted", refreshAfterDeleted)) throw new Error("Could not control deletion reconciliation");

    await callAsyncAppMethod(app, "refreshWorkspaceDeletionRuns");

    expect(appState(app).workspaceDeletionRuns["target-workspace"]).toEqual(completedRun);
    const errorScope = workspaceBrowserErrorScope("local", project.id, "target-workspace");
    expect(appState(app).browserErrors[browserErrorScopeKey(errorScope)]?.message).toContain("Retrying");
    expect(refreshAfterDeleted).toHaveBeenCalledOnce();

    await vi.advanceTimersByTimeAsync(1_000);
    await vi.waitFor(() => { expect(refreshAfterDeleted).toHaveBeenCalledTimes(2); });
    await vi.waitFor(() => { expect(appState(app).workspaceDeletionRuns["target-workspace"]).toBeUndefined(); });
    expect(appState(app).browserErrors[browserErrorScopeKey(errorScope)]).toBeUndefined();
  });

  it("publishes a cross-workspace command terminal atomically on the target route", async () => {
    const originWorkspace: Workspace = { ...workspace, id: "workspace-origin", path: "/repo-origin", label: "origin" };
    const browser = installBrowserWindow("http://localhost/app?project=project-1&workspace=workspace-origin&tool=core%3Aworkspace.terminal&view=workspace");
    const originUrl = browser.url.href;
    const app = createDetachedApp();
    setAppState(app, {
      ...initialAppState(),
      selectedProject: project,
      selectedWorkspace: originWorkspace,
      workspaces: [originWorkspace, workspace],
      workspaceTool: TERMINAL_PANEL_ID,
      mainView: "workspace",
    });
    await markPluginLoadingReady(app);
    if (!Reflect.set(app, "restoreRouteFor", () => {
      setAppState(app, { ...appState(app), selectedWorkspace: workspace });
      return Promise.resolve();
    })) throw new Error("Could not stub successful Terminal workspace restoration");

    const targetTerminal: unknown = callAppMethod(app, "workspaceTerminal", "core", workspace, "local");
    if (!isWorkspacePanelTerminal(targetTerminal)) throw new Error("Target Terminal facade was unavailable");
    targetTerminal.open({ terminalId: "target-terminal-2" });
    await vi.waitFor(() => { expect(browser.url.searchParams.get("pi-web.terminal.workspace.terminal--terminal")).toBe("target-terminal-2"); });

    expect(browser.url.searchParams.get("project")).toBe(project.id);
    expect(browser.url.searchParams.get("workspace")).toBe(workspace.id);
    expect(browser.url.searchParams.get("tool")).toBe(TERMINAL_PANEL_ID);
    expect(browser.url.searchParams.get("pi-web.terminal.workspace.terminal--terminal")).toBe("target-terminal-2");
    expect(browser.url.searchParams.get("pi-web.terminal.workspace.terminal--start")).toBeNull();
    expect(browser.pushed).toHaveLength(1);
    expect(browser.pushed[0]).not.toBe(originUrl);
  });

  it("adds a one-shot start request only when the Terminal surface is explicitly opened", async () => {
    const browser = installBrowserWindow("http://localhost/app?project=project-1&workspace=workspace-1&tool=files%3Aworkspace.files&view=workspace");
    const app = createDetachedApp();
    setAppState(app, {
      ...initialAppState(),
      selectedProject: project,
      selectedWorkspace: workspace,
      workspaces: [workspace],
      workspaceTool: "files:workspace.files",
      mainView: "workspace",
    });
    await markPluginLoadingReady(app);

    callAppMethod(app, "openWorkspaceTool", TERMINAL_PANEL_ID);
    await vi.waitFor(() => { expect(appState(app).workspaceTool).toBe(TERMINAL_PANEL_ID); });

    expect(browser.url.searchParams.get("pi-web.terminal.workspace.terminal--start")).toBe("1");
    expect(browser.url.searchParams.get("pi-web.terminal.workspace.terminal--terminal")).toBeNull();
  });

  it("does not publish a command terminal after its workspace restore is superseded", async () => {
    const otherWorkspace: Workspace = { ...workspace, id: "workspace-2", label: "other" };
    const browser = installBrowserWindow("http://localhost/app?project=project-1&workspace=workspace-2&tool=core%3Aworkspace.terminal&view=workspace");
    const app = createDetachedApp();
    setAppState(app, {
      ...initialAppState(),
      selectedProject: project,
      selectedWorkspace: otherWorkspace,
      workspaces: [workspace, otherWorkspace],
      workspaceTool: TERMINAL_PANEL_ID,
      mainView: "workspace",
    });
    await markPluginLoadingReady(app);
    let finishRestore: () => void = () => undefined;
    let restoreStarted: () => void = () => undefined;
    const started = new Promise<void>((resolve) => { restoreStarted = resolve; });
    const pendingRestore = new Promise<void>((resolve) => { finishRestore = resolve; });
    if (!Reflect.set(app, "restoreRouteFor", () => {
      setAppState(app, { ...appState(app), selectedWorkspace: workspace });
      restoreStarted();
      return pendingRestore;
    })) throw new Error("Could not stub Terminal workspace restoration");
    const opening = callAsyncAppMethod(app, "navigateRuntimeWorkspaceContribution", "local", workspace, {
      contributionId: TERMINAL_PANEL_ID,
      query: { terminal: "terminal-from-command", start: undefined },
    }, {
      selection: { machineId: "local", projectId: project.id, workspaceId: otherWorkspace.id, tool: "core:workspace.terminal", view: "workspace" },
      url: window.location.href,
    });
    await started;
    browser.navigate("http://localhost/app?project=project-1&workspace=workspace-2&tool=core%3Aworkspace.terminal&view=workspace");
    setAppState(app, { ...appState(app), selectedWorkspace: otherWorkspace });
    finishRestore();
    await opening;

    expect(browser.url.searchParams.get("pi-web.terminal.workspace.terminal--terminal")).toBeNull();
    expect(appState(app).selectedWorkspace?.id).toBe(otherWorkspace.id);
  });

  it("binds a remote Terminal facade to the matching machine and backend revision", async () => {
    installBrowserWindow("http://localhost/app?machine=remote-1&project=project-1&workspace=workspace-1");
    const app = createDetachedApp();
    stubPluginLoadRendering(app);
    setAppState(app, {
      ...initialAppState(),
      selectedMachine: remoteMachine,
      selectedProject: project,
      selectedWorkspace: workspace,
      workspaces: [workspace],
    });
    const runtimePluginId = machineScopedBundledPluginId(remoteMachine.id, "pi-web.terminal");
    const run = {
      id: "run-1",
      origin: runtimePluginId,
      projectId: project.id,
      workspaceId: workspace.id,
      terminalId: "terminal-1",
      title: "Build",
      command: "npm run build",
      status: "succeeded",
      exitCode: 0,
      createdAt: "now",
      completedAt: "later",
      metadata: {},
    };
    let requestedUrl = "";
    let requestedInit: RequestInit | undefined;
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      requestedUrl = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      requestedInit = init;
      const response = requestedUrl.endsWith("/terminal.dismiss-run") ? { dismissed: true } : { ...run, dismissalToken: "private-token" };
      return Promise.resolve(new Response(JSON.stringify(response), { status: 200, headers: { "content-type": "application/json" } }));
    });
    vi.stubGlobal("fetch", fetchMock);

    await callAsyncAppMethod(app, "registerExternalPlugins", "Remote plugins", () => Promise.resolve({
      terminalMode: "required",
      declarations: [{ id: runtimePluginId, sourcePluginId: "pi-web.terminal", machineId: remoteMachine.id, machineSpecific: true }],
      registrations: [{
        id: runtimePluginId,
        sourcePluginId: "pi-web.terminal",
        machineId: remoteMachine.id,
        machineSpecific: true,
        backendRevision: "remote-terminal-r7",
        pairedRequestVersion: 1,
        pairedChannelVersion: 1,
        plugin: requiredTerminalPlugin(new TerminalFacade()),
      }],
      failures: [],
    }), remoteMachine.id);

    const handle = await workspacePanelContextFromApp(app).terminal.runCommand({ title: "Build", command: "npm run build" });

    await expect(handle.completed).resolves.toEqual(run);
    expect(fetchMock).toHaveBeenCalledOnce();
    const backendUrl = `${window.location.origin}/api/machines/remote-1/paired-plugin-backends/pi-web.terminal/projects/project-1/workspaces/workspace-1`;
    expect(requestedUrl).toBe(`${backendUrl}/terminal.run`);
    const body = (): unknown => {
      if (typeof requestedInit?.body !== "string") throw new Error("Expected serialized Terminal backend request body");
      return JSON.parse(requestedInit.body);
    };
    expect(body()).toEqual({
      revision: "remote-terminal-r7",
      input: { origin: "core", title: "Build", command: "npm run build", metadata: {}, dismissible: true },
    });
    if (handle.dismiss === undefined) throw new Error("Expected a dismissible handle through the host facade");
    await handle.dismiss();
    expect(requestedUrl).toBe(`${backendUrl}/terminal.dismiss-run`);
    expect(body()).toEqual({
      revision: "remote-terminal-r7",
      input: { runId: run.id, dismissalToken: "private-token" },
    });
  });

  it("gates portable contributions against remote required mode and fences stale callbacks", async () => {
    const app = createApp();
    setAppState(app, {
      ...initialAppState(),
      selectedMachine: remoteMachine,
      selectedProject: project,
      selectedWorkspace: workspace,
      workspaces: [workspace],
    });
    await markPluginLoadingReady(app); // local healthy; remote is still unverified
    if (!Reflect.set(app, "loadPluginsForSelectedMachine", () => Promise.resolve())) {
      throw new Error("Could not isolate selected-machine plugin loading");
    }
    const run = vi.fn();
    await appPluginRegistry(app).register({
      id: "portable",
      machineSpecific: false,
      plugin: {
        apiVersion: 4,
        name: "Portable",
        activate: () => ({ contributions: { actions: [{ id: "act", title: "Portable", run }] } }),
      },
    });
    const portableAction = (): { id: string; run: () => void | Promise<void> } | undefined => {
      const actions = callAppMethod(app, "getDefaultActions");
      if (!isActionArray(actions)) throw new Error("Expected app actions");
      return actions.find((action) => action.id === "portable:act");
    };

    expect(portableAction()).toBeUndefined();
    await installTestTerminalComposition(app, remoteMachine.id);
    const stale = portableAction();
    expect(stale).toBeDefined();
    callAppMethod(app, "setState", {
      selectedMachine: { id: "local", name: "Local", kind: "local", createdAt: "now", updatedAt: "now" },
    });
    await stale?.run();
    expect(run).not.toHaveBeenCalled();
    callAppMethod(app, "setState", { selectedMachine: remoteMachine });

    callAppMethod(app, "clearRequiredTerminal", "local");
    verifiedPluginModes(app).delete("local");
    expect(portableAction()).toBeDefined(); // local failure must not hide a healthy remote

    callAppMethod(app, "clearRequiredTerminal", remoteMachine.id);
    verifiedPluginModes(app).delete(remoteMachine.id);
    expect(portableAction()).toBeUndefined();
    await stale?.run();
    expect(run).not.toHaveBeenCalled();

    await installTestTerminalComposition(app, remoteMachine.id);
    await portableAction()?.run();
    expect(run).toHaveBeenCalledOnce();
  });

  it("fails closed while required Terminal manifest verification is pending", async () => {
    const app = createApp();
    setAppState(app, {
      ...initialAppState(),
      selectedProject: project,
      selectedWorkspace: workspace,
      workspaces: [workspace],
      workspaceTool: TERMINAL_PANEL_ID,
      mainView: "workspace",
    });

    expect(mobileTabIds(app)).toEqual(["navigation", "chat"]);
    await expect(workspacePanelContextFromApp(app).terminal.runCommand({ title: "Pending", command: "true" }))
      .rejects.toThrow("Required Terminal plugin is unavailable");
  });

  it("keeps a missing manifest failed closed until a valid required manifest retry succeeds", async () => {
    const app = createApp();
    stubPluginLoadRendering(app);
    setAppState(app, {
      ...initialAppState(),
      selectedProject: project,
      selectedWorkspace: workspace,
      workspaces: [workspace],
    });
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.mocked(loadExternalPlugins)
      .mockRejectedValueOnce(new Error("Failed to load plugin manifest (404 Not Found)"))
      .mockResolvedValueOnce({
        terminalMode: "required",
        declarations: [{ id: "pi-web.terminal", machineSpecific: true }],
        registrations: [{
          id: "pi-web.terminal",
          machineSpecific: true,
          backendRevision: "terminal-r1",
          pairedRequestVersion: 1,
          pairedChannelVersion: 1,
          plugin: requiredTerminalPlugin(),
        }],
        failures: [],
      });

    await ensureGatewayPluginsLoaded(app);
    expect(displayedError(app)).toContain("404 Not Found");
    expect(mobileTabIds(app)).toEqual(["navigation", "chat"]);
    expect(Reflect.get(app, "gatewayPluginLoadPromise")).toBeUndefined();

    await ensureGatewayPluginsLoaded(app);
    expect(mobileTabIds(app)).toContain(TERMINAL_PANEL_ID);
    expect(loadExternalPlugins).toHaveBeenCalledTimes(2);
  });

  it("preserves an attributable required-load failure through deep-link restoration until valid retry", async () => {
    installBrowserWindow("http://localhost/app?project=project-1&workspace=workspace-1&tool=core%3Aworkspace.terminal");
    const app = createDetachedApp();
    stubPluginLoadRendering(app);
    setAppState(app, { ...initialAppState(), projects: [project] });
    vi.spyOn(console, "warn").mockImplementation(() => undefined);

    await callAsyncAppMethod(app, "registerExternalPlugins", "PI WEB plugins", () =>
      Promise.reject(new Error("Invalid plugin manifest lifecycle payload")));
    expect(displayedError(app)).toContain("Invalid plugin manifest lifecycle payload");

    if (!Reflect.set(app, "loadPluginsForSelectedMachine", () => Promise.resolve())) {
      throw new Error("Could not isolate deep-link plugin loading");
    }
    stubWorkspaceProjectSelection(app, () => {
      callAppMethod(app, "setState", {
        selectedProject: project,
        selectedWorkspace: workspace,
        workspaces: [workspace],
        error: "",
      });
    });
    await callAsyncAppMethod(app, "restoreRouteFor", {
      machineId: undefined,
      projectId: project.id,
      workspaceId: workspace.id,
      sessionId: undefined,
      tool: "core:workspace.terminal",
      view: undefined,
    }, false, { contributionQuery: {} });

    expect(appState(app).selectedWorkspace?.id).toBe(workspace.id);
    expect(appState(app).error).toBe("");
    expect(displayedError(app)).toContain("Invalid plugin manifest lifecycle payload");
    callAppMethod(app, "setState", { error: "temporary workspace error" });
    expect(displayedError(app)).toBe("temporary workspace error");
    callAppMethod(app, "setState", { error: "" });
    expect(displayedError(app)).toContain("Invalid plugin manifest lifecycle payload");

    callAppMethod(app, "setState", { error: "unrelated workspace warning" });
    await callAsyncAppMethod(app, "registerExternalPlugins", "PI WEB plugins", () => Promise.resolve({
      terminalMode: "required",
      declarations: [{ id: "pi-web.terminal", machineSpecific: true }],
      registrations: [{
        id: "pi-web.terminal",
        machineSpecific: true,
        backendRevision: "terminal-r1",
        pairedRequestVersion: 1,
        pairedChannelVersion: 1,
        plugin: requiredTerminalPlugin(),
      }],
      failures: [],
    }));
    expect(appState(app).error).toBe("unrelated workspace warning");
    expect(displayedError(app)).toBe("unrelated workspace warning");
    callAppMethod(app, "setState", { error: "" });
    expect(displayedError(app)).toBe("");
  });

  it("hides the core Terminal surface and rejects helpers in no-plugin recovery", async () => {
    const app = createApp();
    stubPluginLoadRendering(app);
    setAppState(app, {
      ...initialAppState(),
      selectedProject: project,
      selectedWorkspace: workspace,
      workspaces: [workspace],
      workspaceTool: TERMINAL_PANEL_ID,
      mainView: "workspace",
    });
    vi.mocked(loadExternalPlugins).mockResolvedValue({
      terminalMode: "recovery-disabled",
      declarations: [],
      registrations: [],
      failures: [],
    });

    await ensureGatewayPluginsLoaded(app);

    expect(mobileTabIds(app)).toEqual(["navigation", "chat"]);
    const context = workspacePanelContextFromApp(app);
    await expect(context.terminal.runCommand({ title: "Unavailable", command: "true" }))
      .rejects.toThrow("Required Terminal plugin is unavailable");
    context.terminal.open();
    const error = Object.values(appState(app).browserErrors).find((entry) => entry.scope.kind === "machine" && entry.scope.machineId === "local");
    expect(error?.displayMessage?.()).toBe(recovery.t("terminalUnavailable"));
    for (const language of ["en-XA", "ar-XB"]) {
      await localization.setPreferences({ language, formatLocale: "en" });
      expect(error?.displayMessage?.()).toBe(recovery.t("terminalUnavailable"));
    }
  });

  it("hides a failed registered Terminal contribution and re-enables the same paired revision on retry", async () => {
    const app = createApp();
    stubPluginLoadRendering(app);
    setAppState(app, {
      ...initialAppState(),
      selectedProject: project,
      selectedWorkspace: workspace,
      workspaces: [workspace],
      workspaceTool: TERMINAL_PANEL_ID,
      mainView: "workspace",
    });
    const registration = {
      id: "pi-web.terminal",
      machineSpecific: true,
      backendRevision: "terminal-r1",
      pairedRequestVersion: 1 as const,
      pairedChannelVersion: 1 as const,
      plugin: requiredTerminalPlugin(),
    };
    const ordinaryRegistration = {
      id: "ordinary",
      machineSpecific: false,
      plugin: {
        apiVersion: 4 as const,
        name: "Ordinary",
        activate: () => ({
          contributions: {
            actions: [{ id: "act", title: "Ordinary action", run: () => undefined }],
          },
        }),
      },
    };
    vi.spyOn(console, "warn").mockImplementation(() => undefined);

    await callAsyncAppMethod(app, "registerExternalPlugins", "Initial", () => Promise.resolve({
      terminalMode: "required",
      declarations: [testPluginDeclaration(registration), testPluginDeclaration(ordinaryRegistration)],
      registrations: [registration, ordinaryRegistration],
      failures: [],
    }));
    expect(mobileTabIds(app)).toContain(TERMINAL_PANEL_ID);
    expect(callAppMethod(app, "getDefaultActions")).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "ordinary:act" }),
    ]));

    await callAsyncAppMethod(app, "registerExternalPlugins", "Failed retry", () => Promise.resolve({
      terminalMode: "required",
      declarations: [{ id: "pi-web.terminal", machineSpecific: true }],
      registrations: [],
      failures: [{ entry: manifestEntry("pi-web.terminal"), error: new Error("manifest unavailable") }],
    }));
    expect(mobileTabIds(app)).toEqual(["navigation", "chat"]);
    expect(appPluginRegistry(app).hasPlugin("ordinary")).toBe(true);
    expect(callAppMethod(app, "getDefaultActions")).toEqual(expect.not.arrayContaining([
      expect.objectContaining({ id: "pi-web.terminal:view.terminal" }),
      expect.objectContaining({ id: "ordinary:act" }),
    ]));

    await callAsyncAppMethod(app, "registerExternalPlugins", "Recovered", () => Promise.resolve({
      terminalMode: "required",
      declarations: [testPluginDeclaration(registration)],
      registrations: [registration],
      failures: [],
    }));
    expect(mobileTabIds(app)).toContain(TERMINAL_PANEL_ID);
    expect(callAppMethod(app, "getDefaultActions")).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "pi-web.terminal:view.terminal" }),
      expect.objectContaining({ id: "ordinary:act" }),
    ]));
  });

  it("rejects a changed required Terminal revision until the active revision is advertised again", async () => {
    const app = createApp();
    stubPluginLoadRendering(app);
    setAppState(app, {
      ...initialAppState(),
      selectedProject: project,
      selectedWorkspace: workspace,
      workspaces: [workspace],
    });
    const registration = {
      id: "pi-web.terminal",
      machineSpecific: true,
      backendRevision: "terminal-r1",
      pairedRequestVersion: 1 as const,
      pairedChannelVersion: 1 as const,
      plugin: requiredTerminalPlugin(),
    };
    vi.spyOn(console, "warn").mockImplementation(() => undefined);

    await callAsyncAppMethod(app, "registerExternalPlugins", "Initial", () => Promise.resolve({
      terminalMode: "required",
      declarations: [testPluginDeclaration(registration)],
      registrations: [registration],
      failures: [],
    }));
    expect(mobileTabIds(app)).toContain(TERMINAL_PANEL_ID);

    const changed = { ...registration, backendRevision: "terminal-r2" };
    await callAsyncAppMethod(app, "registerExternalPlugins", "Changed", () => Promise.resolve({
      terminalMode: "required",
      declarations: [testPluginDeclaration(changed)],
      registrations: [changed],
      failures: [],
    }));
    expect(mobileTabIds(app)).toEqual(["navigation", "chat"]);
    expect(displayedError(app)).toContain("Required Terminal revision changed");

    await callAsyncAppMethod(app, "registerExternalPlugins", "Restored", () => Promise.resolve({
      terminalMode: "required",
      declarations: [testPluginDeclaration(registration)],
      registrations: [registration],
      failures: [],
    }));
    expect(mobileTabIds(app)).toContain(TERMINAL_PANEL_ID);
    expect(displayedError(app)).toBe("");
  });

  it("surfaces required Terminal activation failure and does not register ordinary plugins", async () => {
    const app = createApp();
    stubPluginLoadRendering(app);
    const terminalFailure = new Error("Terminal activation failed");
    vi.mocked(loadExternalPlugins).mockResolvedValue({
      terminalMode: "required",
      declarations: [
        { id: "pi-web.terminal", machineSpecific: true },
        { id: "info", machineSpecific: false },
      ],
      registrations: [
        {
          id: "pi-web.terminal",
          machineSpecific: true,
          backendRevision: "terminal-r1",
          pairedRequestVersion: 1,
          pairedChannelVersion: 1,
          plugin: {
            apiVersion: 4,
            name: "Terminal",
            activate: () => { throw terminalFailure; },
          },
        },
        { id: "info", machineSpecific: false, plugin: emptyPlugin("Info") },
      ],
      failures: [],
    });
    vi.spyOn(console, "warn").mockImplementation(() => undefined);

    await ensureGatewayPluginsLoaded(app);

    expect(appPluginRegistry(app).hasPlugin("pi-web.terminal")).toBe(false);
    expect(appPluginRegistry(app).hasPlugin("info")).toBe(false);
    expect(displayedError(app)).toContain("Required Terminal plugin failed during browser activation");
    expect(displayedError(app)).toContain("Terminal activation failed");
  });

  it("attributes required Terminal start failure and skips ordinary activation", async () => {
    const app = createApp();
    stubPluginLoadRendering(app);
    const terminal = requiredTerminalPlugin();
    const ordinaryActivate = vi.fn(() => ({ contributions: {} }));
    vi.mocked(loadExternalPlugins).mockResolvedValue({
      terminalMode: "required",
      declarations: [
        { id: "pi-web.terminal", machineSpecific: true },
        { id: "info", machineSpecific: false },
      ],
      registrations: [
        {
          id: "pi-web.terminal",
          machineSpecific: true,
          backendRevision: "terminal-r1",
          pairedRequestVersion: 1,
          pairedChannelVersion: 1,
          plugin: {
            ...terminal,
            activate: async (context) => ({
              ...await terminal.activate(context),
              start: () => { throw new Error("Terminal start failed"); },
            }),
          },
        },
        { id: "info", machineSpecific: false, plugin: { apiVersion: 4, name: "Info", activate: ordinaryActivate } },
      ],
      failures: [],
    });
    vi.spyOn(console, "warn").mockImplementation(() => undefined);

    await ensureGatewayPluginsLoaded(app);

    expect(appPluginRegistry(app).hasPlugin("pi-web.terminal")).toBe(false);
    expect(ordinaryActivate).not.toHaveBeenCalled();
    expect(displayedError(app)).toContain("Required Terminal plugin failed during browser startup");
    expect(displayedError(app)).toContain("Terminal start failed");
  });

  it("rejects a required Terminal capability that only its provider parser accepts", async () => {
    const app = createApp();
    stubPluginLoadRendering(app);
    const laxTerminalToken = Object.freeze({
      pluginId: "pi-web.terminal",
      id: "browser-facade",
      version: 1,
      parse: (value: unknown) => value,
    }) satisfies PluginCapability<unknown, 1>;
    vi.mocked(loadExternalPlugins).mockResolvedValue({
      terminalMode: "required",
      declarations: [{ id: "pi-web.terminal", machineSpecific: true }],
      registrations: [{
        id: "pi-web.terminal",
        machineSpecific: true,
        backendRevision: "terminal-r1",
        pairedRequestVersion: 1,
        pairedChannelVersion: 1,
        plugin: {
          apiVersion: 4,
          name: "Terminal with malformed facade",
          activate: () => ({
            contributions: {},
            provides: [{ capability: laxTerminalToken, value: { version: 1 } }],
          }),
        },
      }],
      failures: [],
    });
    vi.spyOn(console, "warn").mockImplementation(() => undefined);

    await ensureGatewayPluginsLoaded(app);

    expect(appPluginRegistry(app).hasPlugin("pi-web.terminal")).toBe(false);
    expect(displayedError(app)).toContain("Required Terminal plugin failed during browser validation");
    expect(displayedError(app)).toContain("did not provide facade v1");
  });

  it("fails closed before publication when required Terminal omits its typed browser capability", async () => {
    const app = createApp();
    stubPluginLoadRendering(app);
    let lifetimeSignal: AbortSignal | undefined;
    const dispose = vi.fn();
    const ordinaryActivate = vi.fn(() => ({ contributions: {} }));
    vi.mocked(loadExternalPlugins).mockResolvedValue({
      terminalMode: "required",
      declarations: [
        { id: "pi-web.terminal", machineSpecific: true },
        { id: "info", machineSpecific: false },
      ],
      registrations: [
        {
          id: "pi-web.terminal",
          machineSpecific: true,
          backendRevision: "terminal-r1",
          pairedRequestVersion: 1,
          pairedChannelVersion: 1,
          plugin: {
            apiVersion: 4,
            name: "Terminal without facade",
            activate: (context) => {
              lifetimeSignal = context.lifetimeSignal;
              return {
                contributions: { actions: [{ id: "partial", title: "Partial Terminal", run: () => undefined }] },
                dispose: (signal) => { dispose(signal, context.lifetimeSignal.aborted); },
              };
            },
          },
        },
        { id: "info", machineSpecific: false, plugin: { apiVersion: 4, name: "Info", activate: ordinaryActivate } },
      ],
      failures: [],
    });
    vi.spyOn(console, "warn").mockImplementation(() => undefined);

    await ensureGatewayPluginsLoaded(app);

    expect(lifetimeSignal?.aborted).toBe(true);
    expect(dispose).toHaveBeenCalledWith(expect.any(AbortSignal), true);
    expect(appPluginRegistry(app).hasPlugin("pi-web.terminal")).toBe(false);
    expect(appPluginRegistry(app).hasPlugin("info")).toBe(false);
    expect(ordinaryActivate).not.toHaveBeenCalled();
    expect(callAppMethod(app, "getDefaultActions")).toEqual(expect.not.arrayContaining([
      expect.objectContaining({ id: "pi-web.terminal:partial" }),
    ]));
    expect(displayedError(app)).toContain("Required Terminal plugin failed during browser validation");
    expect(displayedError(app)).toContain("did not provide required capability pi-web.terminal/browser-facade v1");
  });

  it("begins browser plugin shutdown synchronously when the app disconnects", async () => {
    const app = createApp();
    let lifetimeSignal: AbortSignal | undefined;
    let disposalSignal: AbortSignal | undefined;
    const disposed = deferredValue<undefined>();
    await appPluginRegistry(app).register({
      id: "shutdown-probe",
      plugin: {
        apiVersion: 4,
        name: "Shutdown probe",
        activate: (context) => {
          lifetimeSignal = context.lifetimeSignal;
          return {
            contributions: {},
            dispose: (signal) => {
              disposalSignal = signal;
              disposed.resolve(undefined);
            },
          };
        },
      },
    });

    app.disconnectedCallback();

    expect(lifetimeSignal?.aborted).toBe(true);
    await disposed.promise;
    await vi.waitFor(() => { expect(disposalSignal?.aborted).toBe(true); });
    expect(appPluginRegistry(app).hasPlugin("shutdown-probe")).toBe(false);
  });

  it("cancels primary and background reconnects when detached test apps are disposed", async () => {
    class FakeWebSocket {
      static readonly CONNECTING = 0;
      static readonly instances: FakeWebSocket[] = [];
      readyState = 1;
      onclose: (() => void) | null = null;

      constructor() { FakeWebSocket.instances.push(this); }
      close(): void { this.readyState = 3; }
    }
    vi.useFakeTimers();
    vi.stubGlobal("WebSocket", FakeWebSocket);
    const app = createApp();
    await markPluginLoadingReady(app);
    const localMachine: Machine = { id: "local", name: "Local", kind: "local", createdAt: "now", updatedAt: "now" };
    setAppState(app, { ...initialAppState(), machines: [localMachine, remoteMachine], selectedMachine: remoteMachine });
    callAppMethod(app, "connectRealtime");
    callAppMethod(app, "syncMachineActivitySubscriptions");
    expect(FakeWebSocket.instances).toHaveLength(2);

    for (const transport of FakeWebSocket.instances) {
      transport.close();
      transport.onclose?.();
    }
    expect(vi.getTimerCount()).toBe(2);

    await disposeTestApps();

    for (const transport of FakeWebSocket.instances) transport.onclose?.();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(FakeWebSocket.instances).toHaveLength(2);
  });

  it("retries a plugin whose activation failed without retaining partial contributions", async () => {
    const app = createApp();
    stubPluginLoadRendering(app);
    let activationAttempts = 0;
    const retryable: PiWebPlugin = {
      apiVersion: 4,
      name: "Retryable",
      activate: () => {
        activationAttempts += 1;
        if (activationAttempts === 1) {
          return {
            contributions: {
              actions: [
                { id: "action", title: "Partial", run: () => undefined },
                { id: "action", title: "Duplicate", run: () => undefined },
              ],
            },
          };
        }
        return { contributions: { actions: [{ id: "action", title: "Ready", run: () => undefined }] } };
      },
    };
    vi.mocked(loadExternalPlugins).mockResolvedValue({
      terminalMode: "required",
      declarations: [
        { id: "pi-web.terminal", machineSpecific: true },
        { id: "retryable", machineSpecific: false },
      ],
      registrations: [
        {
          id: "pi-web.terminal",
          machineSpecific: true,
          backendRevision: "terminal-r1",
          pairedRequestVersion: 1,
          pairedChannelVersion: 1,
          plugin: requiredTerminalPlugin(),
        },
        { id: "retryable", machineSpecific: false, plugin: retryable },
      ],
      failures: [],
    });
    vi.spyOn(console, "warn").mockImplementation(() => undefined);

    await ensureGatewayPluginsLoaded(app);
    expect(appPluginRegistry(app).hasPlugin("retryable")).toBe(false);
    expect(Reflect.get(app, "gatewayPluginLoadPromise")).toBeUndefined();

    await ensureGatewayPluginsLoaded(app);

    expect(activationAttempts).toBe(2);
    expect(appPluginRegistry(app).hasPlugin("retryable")).toBe(true);
    expect(appPluginRegistry(app).getActions(createPluginRuntimeContext(app)).filter(({ pluginId }) => pluginId === "retryable").map(({ title }) => title)).toEqual(["Ready"]);
  });
});

async function mountStandardSidebar(app: PiWebApp) {
  vi.spyOn(navigationOrderPort, "load").mockResolvedValue({ ids: [], revision: 0 });
  // Use the fixture's existing lifecycle admission; route tests still need required Terminal.
  await appPluginRegistry(app).register({ id: "standard-sidebar", plugin: adaptPublicPlugin(standardSidebar) });
  const host = document.createElement("div");
  document.body.append(host);
  render(callAppMethod(app, "renderSidebar"), host);
  const panel = host.querySelector("pi-web-bundled-standard-sidebar");
  if (!(panel instanceof LitElement)) throw new Error("Standard Sidebar not rendered");
  await panel.updateComplete;
  return { host, panel };
}

function createApp(): PiWebApp {
  installBrowserWindow("http://localhost/app");
  return createDetachedApp();
}

function createDetachedApp(): PiWebApp {
  const app = new PiWebApp();
  const shell: unknown = Reflect.get(app, "appShell");
  if (!(shell instanceof AppShellController)) throw new Error("App shell unavailable");
  // Detached fixtures do not receive browser media-query updates. Default to desktop tabs.
  shell.isDesktopSideBySideLayout = true;
  testApps.add(app);
  return app;
}

async function disposeTestApps(): Promise<void> {
  // Detached fixtures never receive a DOM disconnection when the body is cleared.
  // Shut down their socket owners before restoring timers and browser globals.
  for (const app of testApps) {
    app.disconnectedCallback();
    await appPluginRegistry(app).dispose();
  }
}

function installBrowserWindow(href: string): {
  readonly url: URL;
  readonly pushed: string[];
  readonly replaced: string[];
  navigate(next: string): void;
} {
  const originalPush = History.prototype.pushState.bind(window.history);
  const originalReplace = History.prototype.replaceState.bind(window.history);
  const appRelativeUrl = (target: string) => {
    const url = new URL(target, window.location.href);
    return `${url.pathname}${url.search}${url.hash}`;
  };
  originalPush({}, "", appRelativeUrl(href));
  const pushed: string[] = [];
  const replaced: string[] = [];
  vi.spyOn(window.history, "pushState").mockImplementation((state, title, next) => {
    originalPush(state, title, next);
    pushed.push(window.location.href);
  });
  vi.spyOn(window.history, "replaceState").mockImplementation((state, title, next) => {
    originalReplace(state, title, next);
    replaced.push(window.location.href);
  });
  return {
    get url() { return new URL(window.location.href); },
    pushed,
    replaced,
    navigate: (next) => { originalReplace({}, "", appRelativeUrl(next)); },
  };
}

function setAppState(app: PiWebApp, state: ReturnType<typeof initialAppState>): void {
  if (!Reflect.set(app, "state", state)) throw new Error("Could not set PiWebApp state");
}

function appState(app: PiWebApp): ReturnType<typeof initialAppState> {
  const state: unknown = Reflect.get(app, "state");
  if (!isAppState(state)) throw new Error("PiWebApp state was unavailable");
  return state;
}

function displayedError(app: PiWebApp): string {
  const value = callAppMethod(app, "displayedError");
  if (typeof value !== "string") throw new Error("PiWebApp displayed error was unavailable");
  return value;
}

function workspacePanelContextFromApp(app: PiWebApp): WorkspacePanelContext {
  const createContext: unknown = Reflect.get(app, "createWorkspacePanelContext");
  if (typeof createContext !== "function") throw new Error("PiWebApp workspace-panel context factory was unavailable");
  const context: unknown = Reflect.apply(createContext, app, [workspace]);
  if (!isWorkspacePanelContext(context)) throw new Error("PiWebApp workspace-panel context was invalid");
  return context;
}

function machineNavigationSnapshot(app: PiWebApp, machineId: string): MachineNavigationSnapshot | undefined {
  const memory: unknown = Reflect.get(app, "machineNavigation");
  if (typeof memory !== "object" || memory === null) throw new Error("PiWebApp machine-navigation memory was unavailable");
  const latest: unknown = Reflect.get(memory, "latest");
  if (typeof latest !== "function") throw new Error("PiWebApp machine-navigation latest lookup was unavailable");
  const snapshot: unknown = Reflect.apply(latest, memory, [machineId]);
  if (snapshot === undefined) return undefined;
  if (!isMachineNavigationSnapshot(snapshot)) throw new Error("PiWebApp machine-navigation snapshot was invalid");
  return snapshot;
}

function isAppState(value: unknown): value is ReturnType<typeof initialAppState> {
  return typeof value === "object" && value !== null && "mainView" in value && "workspaceTool" in value;
}

function isWorkspacePanelContext(value: unknown): value is WorkspacePanelContext {
  return typeof value === "object" && value !== null && "workspace" in value && "machine" in value && "files" in value;
}

function isMachineNavigationSnapshot(value: unknown): value is MachineNavigationSnapshot {
  return typeof value === "object" && value !== null && "machineId" in value && "surface" in value;
}

function mobileTabIds(app: PiWebApp): string[] {
  const tabs = callAppMethod(app, "mobileMainTabs");
  if (!Array.isArray(tabs)) throw new Error("PiWebApp mobile tabs were unavailable");
  return tabs.map((tab: unknown) => {
    if (typeof tab !== "object" || tab === null || !("id" in tab) || typeof tab.id !== "string") throw new Error("PiWebApp mobile tab was invalid");
    return tab.id;
  });
}

function appPluginRegistry(app: PiWebApp): PluginRegistry {
  const registry: unknown = Reflect.get(app, "plugins");
  if (!(registry instanceof PluginRegistry)) throw new Error("PiWebApp PluginRegistry was unavailable");
  return registry;
}

function createPluginRuntimeContext(app: PiWebApp): PluginRuntimeContext {
  const createContext: unknown = Reflect.get(app, "createPluginRuntimeContext");
  if (typeof createContext !== "function") throw new Error("PiWebApp plugin runtime context factory was unavailable");
  const context: unknown = Reflect.apply(createContext, app, []);
  if (!isPluginRuntimeContext(context)) throw new Error("PiWebApp returned an invalid plugin runtime context");
  return context;
}

async function ensureGatewayPluginsLoaded(app: PiWebApp): Promise<void> {
  const ensure: unknown = Reflect.get(app, "ensureGatewayPluginsLoaded");
  if (typeof ensure !== "function") throw new Error("PiWebApp gateway plugin loader was unavailable");
  const result: unknown = Reflect.apply(ensure, app, []);
  if (!(result instanceof Promise)) throw new Error("PiWebApp gateway plugin loader did not return a promise");
  await result;
}

function isAsyncVoidCallback(value: unknown): value is () => void | Promise<void> {
  return typeof value === "function";
}

function isPluginRuntimeContext(value: unknown): value is PluginRuntimeContext {
  if (typeof value !== "object" || value === null) return false;
  return "refreshWorkspacePanels" in value && typeof value.refreshWorkspacePanels === "function";
}

function stubPluginLoadRendering(app: PiWebApp): void {
  if (!Reflect.set(app, "applyPreferredTheme", () => undefined)) throw new Error("Could not stub theme application");
  if (!Reflect.set(app, "requestUpdate", () => undefined)) throw new Error("Could not stub Lit update scheduling");
}

function pluginWithPanel(name: string, onInvalidate: (context: WorkspacePanelContext, invalidation?: WorkspaceInvalidation) => void | Promise<void>): PiWebPlugin {
  return {
    apiVersion: 4,
    name,
    activate: ({ html }) => ({
      contributions: {
        workspacePanels: [{ id: "workspace.panel", title: name, invalidationResources: ["workspace.files"], onInvalidate, render: () => html`<p>${name}</p>` }],
      },
    }),
  };
}

async function registerFilesRuntimePanel(
  app: PiWebApp,
  runtime: FilesRuntime,
  files: WorkspaceFilesCapabilityV1,
  contexts: PublicWorkspacePanelContext[],
): Promise<void> {
  await appPluginRegistry(app).register({
    id: "files",
    plugin: {
      apiVersion: 4,
      name: "Files host integration",
      activate: ({ html }) => ({
        contributions: {
          workspacePanels: [{
            id: "workspace.files",
            title: "Files",
            invalidationResources: ["workspace.files"],
            onInvalidate: (context, invalidation) => {
              const runtimeContext: PublicWorkspacePanelContext = {
                navigate: context.navigate,
                machine: context.machine,
                workspace: context.workspace,
                files,
                ...(context.peer === undefined ? {} : { peer: context.peer }),
                host: context.host,
                prompt: context.prompt,
                terminal: context.terminal,
                ...(context.navigation === undefined ? {} : { navigation: context.navigation }),
              };
              contexts.push(runtimeContext);
              return runtime.invalidate(runtimeContext, invalidation);
            },
            render: () => html`<p>Files</p>`,
          }],
        },
      }),
    },
  });
}

function runtimeRecoverySession(workspace: Workspace): SessionInfo {
  return { id: "session-next", cwd: workspace.path, path: `${workspace.path}/session-next`, created: "now", modified: "now", messageCount: 0, firstMessage: "" };
}

// Keep route, workspace and session reconciliation real; replace only I/O and
// unrelated background refreshes so a successful restore can choose a session.
async function installRuntimeRecoveryBoundaries(
  app: PiWebApp,
  loadWorkspaces: () => Promise<Workspace[]>,
  session: SessionInfo,
): Promise<SessionController> {
  await markPluginLoadingReady(app);
  vi.spyOn(app, "requestUpdate").mockImplementation(() => undefined);
  if (!Reflect.set(app, "refreshWorkspaceDeletionRuns", () => Promise.resolve())) throw new Error("Could not stub deletion refresh");
  const workspaces: unknown = Reflect.get(app, "workspaces");
  if (typeof workspaces !== "object" || workspaces === null) throw new Error("Missing workspace controller");
  if (!Reflect.set(workspaces, "api", {
    workspaceResolution: workspaceResolutionLoader(loadWorkspaces),
    sessions: () => Promise.resolve([session]),
  })) throw new Error("Could not stub workspace API");
  const sessions: unknown = Reflect.get(app, "sessions");
  if (!(sessions instanceof SessionController)) throw new Error("Missing session controller");
  const socket: SessionEventSocket = {
    connect: () => undefined,
    setHandler: () => undefined,
    reconnect: () => undefined,
    close: () => undefined,
  };
  if (!Reflect.set(sessions, "socket", socket)
    || !Reflect.set(sessions, "notifications", undefined)
    || !Reflect.set(sessions, "api", {
      transcriptSnapshot: () => Promise.resolve({
        page: { messages: [], start: 0, total: 0 },
        status: { sessionId: session.id, isStreaming: false, isCompacting: false, isBashRunning: false, pendingMessageCount: 0, queuedMessages: [], tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }, cost: 0 },
        seq: 0, partial: null,
      }),
      thinkingLevels: () => Promise.resolve({ levels: [] }),
    })) throw new Error("Could not stub session boundaries");
  return sessions;
}

async function markPluginLoadingReady(app: PiWebApp, loadedMachineIds: readonly string[] = []): Promise<void> {
  if (!Reflect.set(app, "gatewayPluginLoadPromise", Promise.resolve())) throw new Error("Could not mark gateway plugins loaded");
  if (!Reflect.set(app, "gatewayPluginLoadAttemptComplete", true)) throw new Error("Could not mark gateway plugin loading complete");
  const loaded: unknown = Reflect.get(app, "loadedMachinePluginIds");
  if (!(loaded instanceof Set)) throw new Error("PiWebApp loaded-machine plugin set was unavailable");
  await installTestTerminalComposition(app, "local");
  for (const machineId of loadedMachineIds) {
    loaded.add(machineId);
    await installTestTerminalComposition(app, machineId);
  }
}

async function installTestTerminalComposition(app: PiWebApp, machineId: string): Promise<void> {
  const runtimePluginId = machineId === "local"
    ? "pi-web.terminal"
    : machineScopedBundledPluginId(machineId, "pi-web.terminal");
  const registry = appPluginRegistry(app);
  if (!registry.hasPlugin(runtimePluginId)) {
    await registry.register({
      id: runtimePluginId,
      sourcePluginId: "pi-web.terminal",
      ...(machineId === "local" ? {} : { machineId }),
      machineSpecific: true,
      backendRevision: `${machineId}-terminal-r1`,
      pairedRequestVersion: 1,
      pairedChannelVersion: 1,
      plugin: requiredTerminalPlugin(),
    });
  }
  const compositions: unknown = Reflect.get(app, "requiredTerminalByMachine");
  if (!(compositions instanceof Map)) throw new Error("PiWebApp required Terminal composition map was unavailable");
  compositions.set(machineId, {
    binding: {
      registrationPluginId: runtimePluginId,
      sourcePluginId: "pi-web.terminal",
      backendRevision: `${machineId}-terminal-r1`,
      pairedRequestVersion: 1,
      pairedChannelVersion: 1,
    },
    facade: testTerminalFacade(),
  });
  setVerifiedPluginMode(app, machineId, "required");
}

function setVerifiedPluginMode(app: PiWebApp, machineId: string, mode: "required" | "recovery-disabled"): void {
  verifiedPluginModes(app).set(machineId, mode);
}

function verifiedPluginModes(app: PiWebApp): Map<unknown, unknown> {
  const modes: unknown = Reflect.get(app, "verifiedPluginModeByMachine");
  if (!(modes instanceof Map)) throw new Error("PiWebApp verified plugin mode map was unavailable");
  return modes;
}

function stubRouteMachineSelection(app: PiWebApp, applySelection: () => void): void {
  if (!Reflect.set(app, "restoreRouteMachine", () => {
    applySelection();
    return Promise.resolve(true);
  })) throw new Error("Could not stub machine route selection");
}

function stubCommittedRouteRestore(app: PiWebApp, applySelection: () => void): void {
  if (!Reflect.set(app, "restoreRouteFor", () => {
    applySelection();
    return Promise.resolve();
  })) throw new Error("Could not stub committed route reconciliation");
}

function workspaceResolutionLoader<Args extends unknown[]>(load: (...args: Args) => Promise<Workspace[]>): (...args: Args) => Promise<WorkspaceProviderResolution> {
  return async (...args) => {
    const workspaces = await load(...args);
    return { projectId: workspaces[0]?.projectId ?? project.id, status: "provider", ownerPluginId: "git", diagnostics: [], workspaces };
  };
}

function stubWorkspaceProjectSelection(app: PiWebApp, applySelection: () => void): void {
  const controller: unknown = Reflect.get(app, "workspaces");
  if (typeof controller !== "object" || controller === null) throw new Error("PiWebApp workspace controller was unavailable");
  if (!Reflect.set(controller, "selectProject", () => {
    applySelection();
    return Promise.resolve();
  })) throw new Error("Could not stub workspace project selection");
}

function rememberMachineNavigationSnapshot(app: PiWebApp, snapshot: MachineNavigationSnapshot): void {
  const memory: unknown = Reflect.get(app, "machineNavigation");
  if (typeof memory !== "object" || memory === null) throw new Error("PiWebApp machine-navigation memory was unavailable");
  const remember: unknown = Reflect.get(memory, "remember");
  if (typeof remember !== "function") throw new Error("PiWebApp machine-navigation remember operation was unavailable");
  Reflect.apply(remember, memory, [snapshot]);
}

function latestFilesContext(contexts: readonly PublicWorkspacePanelContext[], machineId: string): PublicWorkspacePanelContext {
  for (let index = contexts.length - 1; index >= 0; index -= 1) {
    const context = contexts[index];
    if (context?.machine.id === machineId) return context;
  }
  throw new Error(`Files did not receive a context for ${machineId}`);
}

function historyUrl(entries: readonly string[], index: number): URL {
  const entry = entries[index];
  if (entry === undefined) throw new Error(`Missing history entry ${String(index)}`);
  return new URL(entry);
}

function testWorkspaceFiles(overrides: Partial<WorkspaceFilesCapabilityV1> = {}): WorkspaceFilesCapabilityV1 {
  return {
    capabilityVersion: 1,
    defaultUploadFolder: ".pi-web/uploads",
    maxInlinePreviewBytes: 1024 * 1024,
    readFile: () => Promise.reject(new Error("Unexpected file read")),
    listFiles: (path) => Promise.resolve({ path, entries: [], scannedAt: "2026-06-25T00:00:00.000Z", truncated: false }),
    writeFile: () => Promise.reject(new Error("Unexpected file write")),
    deleteFile: () => Promise.reject(new Error("Unexpected file delete")),
    moveFile: () => Promise.reject(new Error("Unexpected file move")),
    previewUrl: (path) => `https://example.test/preview/${encodeURIComponent(path)}`,
    downloadUrl: (path) => `https://example.test/download/${encodeURIComponent(path)}`,
    uploadFile: () => { throw new Error("Unexpected file upload"); },
    ...overrides,
  };
}

function requiredTerminalPlugin(facade: RequiredTerminalBrowserFacadeV1 = testTerminalFacade()): PiWebPlugin {
  return {
    apiVersion: 4,
    name: "Terminal",
    activate: ({ html, runtimePluginId }) => ({
      provides: [{ capability: TERMINAL_BROWSER_FACADE_CAPABILITY, value: facade }],
      contributions: {
        workspacePanels: [{
          id: "workspace.terminal",
          title: "Terminal",
          order: 30,
          render: () => html`<p>Terminal</p>`,
        }],
        actions: [{
          id: "view.terminal",
          title: "Go to Terminal",
          shortcutAliases: ["core:view.terminal"],
          run: (context) => { context.selectWorkspaceTool(`${runtimePluginId}:workspace.terminal`); },
        }],
      },
    }),
  };
}

function testTerminalFacade(): RequiredTerminalBrowserFacadeV1 {
  const facade = new TerminalFacade();
  return {
    version: 1 as const,
    createWorkspaceTerminal: (binding: RequiredTerminalWorkspaceBindingV1) => {
      const terminal = facade.createWorkspaceTerminal(binding);
      return {
        open: (options) => { terminal.open(options); },
        runCommand: () => Promise.reject(new Error("Test Terminal command execution was not configured")),
      };
    },
    listCommandRuns: () => Promise.resolve([]),
    parseCommandRun: () => { throw new Error("Test Terminal command parsing was not configured"); },
  };
}

function replaceTestTerminalFacade(app: PiWebApp, facade: RequiredTerminalBrowserFacadeV1): void {
  const compositions: unknown = Reflect.get(app, "requiredTerminalByMachine");
  if (!(compositions instanceof Map)) throw new Error("PiWebApp required Terminal composition map was unavailable");
  const composition: unknown = compositions.get("local");
  if (!isRequiredTerminalComposition(composition)) throw new Error("Local Terminal composition was unavailable");
  compositions.set("local", { ...composition, facade });
}

function deferredValue<T>(): { promise: Promise<T>; resolve(value: T): void } {
  let resolvePromise: (value: T) => void = () => undefined;
  const promise = new Promise<T>((resolve) => { resolvePromise = resolve; });
  return { promise, resolve: resolvePromise };
}

function isRequiredTerminalComposition(value: unknown): value is { binding: unknown; facade: unknown } {
  return typeof value === "object" && value !== null && "binding" in value && "facade" in value;
}

function isWorkspacePanelTerminal(value: unknown): value is WorkspacePanelContext["terminal"] {
  return typeof value === "object"
    && value !== null
    && "open" in value
    && typeof value.open === "function"
    && "runCommand" in value
    && typeof value.runCommand === "function";
}

function isWorkspacePanelNavigation(value: unknown): value is WorkspacePanelNavigationV1 {
  return typeof value === "object"
    && value !== null
    && "set" in value
    && typeof value.set === "function";
}

function emptyPlugin(name: string): PiWebPlugin {
  return { apiVersion: 4, name, activate: () => ({ contributions: {} }) };
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolveDeferred: ((value: T) => void) | undefined;
  const promise = new Promise<T>((resolve) => { resolveDeferred = resolve; });
  if (resolveDeferred === undefined) throw new Error("Deferred promise was not initialized");
  return { promise, resolve: resolveDeferred };
}

function beginNavigationOperation(app: PiWebApp, scope: readonly NavigationScope[]): NavigationFreshness {
  const begin: unknown = Reflect.get(app, "beginNavigationOperation");
  if (typeof begin !== "function") throw new Error("PiWebApp navigation-operation coordinator was unavailable");
  const operation: unknown = Reflect.apply(begin, app, [scope]);
  if (!isNavigationFreshness(operation)) throw new Error("PiWebApp navigation-operation token was invalid");
  return operation;
}

function isNavigationFreshness(value: unknown): value is NavigationFreshness {
  return typeof value === "object"
    && value !== null
    && "generation" in value
    && typeof value.generation === "number"
    && "scope" in value
    && Array.isArray(value.scope)
    && "isCurrent" in value
    && typeof value.isCurrent === "function";
}

function pluginWithAction(name: string, actionId: string): PiWebPlugin {
  return {
    apiVersion: 4,
    name,
    activate: () => ({ contributions: { actions: [{ id: actionId, title: name, run: () => undefined }] } }),
  };
}

function callAppMethod(app: PiWebApp, name: string, ...args: unknown[]): unknown {
  const method: unknown = Reflect.get(app, name);
  if (typeof method !== "function") throw new Error(`PiWebApp.${name} is not callable`);
  return Reflect.apply(method, app, args);
}

async function callAsyncAppMethod(app: PiWebApp, name: string, ...args: unknown[]): Promise<void> {
  await callAppMethod(app, name, ...args);
}

function isAction(value: unknown): value is { id: string; run: () => void | Promise<void> } {
  return typeof value === "object" && value !== null && "id" in value && typeof value.id === "string" && "run" in value && typeof value.run === "function";
}

function isActionArray(value: unknown): value is { id: string; run: () => void | Promise<void> }[] {
  return Array.isArray(value) && value.every((candidate: unknown) => isAction(candidate));
}

function testPluginDeclaration(registration: PiWebPluginRegistration): PiWebPluginRegistrationDeclaration {
  return {
    id: registration.id,
    ...(registration.machineId === undefined ? {} : { machineId: registration.machineId }),
    ...(registration.sourcePluginId === undefined ? {} : { sourcePluginId: registration.sourcePluginId }),
    ...(registration.manifestSource === undefined ? {} : { manifestSource: registration.manifestSource }),
    ...(registration.manifestScope === undefined ? {} : { manifestScope: registration.manifestScope }),
    ...(registration.machineSpecific === undefined ? {} : { machineSpecific: registration.machineSpecific }),
  };
}

function manifestEntry(id: string): PluginManifestEntry {
  return { id, module: `./${id}/plugin.js`, machineSpecific: false };
}

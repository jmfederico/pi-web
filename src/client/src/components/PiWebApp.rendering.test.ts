// @vitest-environment happy-dom
import { installNativeDialogFake } from "./nativeDialog.testSupport";
installNativeDialogFake();
import { installPopoverFake } from "./anchoredPopup.testSupport";
installPopoverFake();

import { LitElement, html } from "lit";
import { useDeferredContent, settleDeferredContent } from "../formatting/deferredContent.testSupport";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initialAppState, type AppState } from "../appState";
import type { SessionInfo, SessionStatus, SessionWarning, Workspace } from "../api";
import { api, configApi, trustApi, workspacesApi } from "../api";
import { navigationOrderPort } from "../api/navigationOrder";
import { SessionController } from "../controllers/sessionController";
import { reportBrowserError, sessionBrowserErrorScope, workspaceBrowserErrorScope, type BrowserErrorRecovery } from "../browserErrors";
import { machineSessionKey } from "../machineKeys";
import { saveDraft } from "../promptDraftStorage";
import { clearStagedAttachments, saveStagedAttachments } from "../promptAttachmentStaging";
import { PromptEditor } from "./PromptEditor";
import { StatusBar } from "./StatusBar";
import { PluginRegistry } from "../plugins/registry";
import type { ExternalPluginLoadResult } from "../plugins/external";
import type { ContentRendererInput, PluginCatalogChange, SidebarPanelContributionV6 } from "../../../plugin-api";
import * as core from "../plugins/core";
import type { WorkspacePanelContext } from "../plugins/types";
import { PiWebApp } from "./PiWebApp";
import { themeStylesheetFetch } from "./themeStylesheetFetch.testSupport";
import * as themeCatalogApi from "../themeCatalog";
import { ChatView } from "./ChatView";
import { ConversationLayout } from "./ConversationLayout";
import type { ActionPalette } from "./ActionPalette";
import { FormattedText } from "./FormattedText";
import { ContentRendererHost } from "./ContentRendererHost";
import { WorkspacePanel } from "./WorkspacePanel";
import { registerStandardSidebar } from "./standardSidebar.testSupport";
import { machineStatusSnapshot } from "../machineStatus.testSupport";
import { loadNavigationPreferences, moveNavigationTab, saveNavigationPreferences } from "../navigationPreferences";
import { NavigationDialog } from "./appShell/NavigationDialog";
import type { AppMobileMainTabs } from "./appShell/AppMobileMainTabs";
import { deepActiveElement } from "./modalLayerRegistry";
import { AppShellController } from "../appShell/appShellController";
import { configResponse, deferred } from "./SettingsDialog.testSupport";
import { localization } from "../localization/browser";
import { appFeedbackMessages } from "../appFeedbackMessages";

// Exercise the real shell and child rendering without starting API/socket
// orchestration. The inherited Lit controllers and update lifecycle still run.
class RenderOnlyApp extends PiWebApp {
  override connectedCallback(): void {
    LitElement.prototype.connectedCallback.call(this);
  }
}
customElements.define("render-only-pi-web-app", RenderOnlyApp);

const workspace: Workspace = { id: "workspace", projectId: "project", path: "/repo", label: "main", isMain: true, effectiveConfig: {} };
const session: SessionInfo = { id: "session", path: "/repo/session.jsonl", cwd: "/repo", name: "Current chat", created: "now", modified: "now", messageCount: 1, firstMessage: "hello" };

const unexpectedRequest = vi.fn(() => Promise.reject(new Error("Rendering tests must not make network requests")));

beforeEach(() => {
  unexpectedRequest.mockClear();
  window.history.replaceState(null, "", "/");
  vi.stubGlobal("fetch", themeStylesheetFetch(unexpectedRequest));
  vi.spyOn(navigationOrderPort, "load").mockResolvedValue({ ids: [], revision: 0 });
  // Theme discovery is outside this render-only fixture's orchestration boundary.
  vi.spyOn(themeCatalogApi, "loadThemeBootstrap").mockResolvedValue({ catalog: { themes: [], themePairs: [] }, stylesheets: [] });
  vi.spyOn(themeCatalogApi, "loadThemeCatalog").mockResolvedValue({ themes: [], themePairs: [] });
  // Scroll scheduling is not under test; happy-dom supplies no layout metrics.
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("cancelAnimationFrame", () => undefined);
});

useDeferredContent();

function panelToggle(app: PiWebApp, label: string): HTMLButtonElement {
  for (const host of app.renderRoot.querySelectorAll("app-sidebar-header, workspace-panel, app-mobile-main-tabs")) {
    const button = host.shadowRoot?.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
    if (button !== undefined && button !== null) return button;
  }
  throw new Error(`Expected ${label}`);
}

afterEach(async () => {
  document.body.replaceChildren();
  vi.useRealTimers();
  await localization.setPreferences({ language: "en", formatLocale: "en" });
  clearStagedAttachments(machineSessionKey("local", session.id));
  localStorage.clear();
  sessionStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  expect(unexpectedRequest).not.toHaveBeenCalled();
});

describe("primary sidebar", () => {
  it.each([false, true])("switches and remembers the panel outside navigation state (mobile: %s)", async (mobile) => {
    const url = "/?project=project&workspace=workspace&session=session";
    window.history.replaceState(null, "", url);
    const push = vi.spyOn(window.history, "pushState");
    const replace = vi.spyOn(window.history, "replaceState");
    const patch: Partial<AppState> = { selectedWorkspace: workspace, selectedSession: session, sessions: [session], mainView: "navigation" };
    const mount = async () => {
      const app = mobile ? (await mountMobileNavigationApp(patch)).app : await mountApp(patch);
      await settle(app);
      return app;
    };
    let count = 0;
    const panel: SidebarPanelContributionV6 = {
      id: "custom", title: "Custom",
      render: ({ state, helpers }) => html`
        <button type="button" @click=${() => { count += 1; helpers.requestRender(); }}>
          ${state.selectedSession?.name}: ${count}
        </button>
      `,
    };
    const app = await mount();
    const frame = app.shadowRoot?.querySelector(mobile ? ".mobile-navigation-panel" : "aside");
    expect(frame?.querySelector(".sidebar-panel-switcher")).toBeNull();
    expect(frame?.querySelector("pi-web-bundled-standard-sidebar")).not.toBeNull();
    const headerSelector = mobile ? "app-context-bar" : "app-sidebar-header";
    const sharedHeader = app.shadowRoot?.querySelector(headerSelector);
    if (mobile) expect(frame?.querySelector("app-sidebar-header")).toBeNull();
    await registerSidebar(app, panel);
    const custom = sidebarButton(app, "Custom");
    custom.focus();
    custom.click();
    await settle(app);
    expect(app.shadowRoot?.querySelector(headerSelector)).toBe(sharedHeader);
    if (mobile) expect(frame?.querySelector("app-sidebar-header")).toBeNull();
    expect(frame?.querySelector("pi-web-bundled-standard-sidebar")).toBeNull();
    expect(namedButton(sharedHeader?.shadowRoot, "Show Actions").disabled).toBe(false);
    expect(deepActiveElement(document)).toBe(custom);
    namedButton(frame, "Current chat: 0").click();
    await settle(app);
    expect(namedButton(frame, "Current chat: 1")).toBeDefined();
    custom.blur();
    app.remove();

    const reloaded = await mount();
    expect(sidebarRoot(reloaded)).toBeTruthy();
    await registerSidebar(reloaded, panel);
    expect(sidebarButton(reloaded, "Custom").getAttribute("aria-pressed")).toBe("true");
    sidebarButton(reloaded, "Standard").click();
    await settle(reloaded);
    expect(sidebarRoot(reloaded)?.querySelector("#navigation-sessions")?.textContent).toContain("Current chat");
    expect(window.location.pathname + window.location.search).toBe(url);
    expect(push).not.toHaveBeenCalled();
    expect(replace).not.toHaveBeenCalled();
  });

  it("invalidates a cached sidebar row after the delete shortcut stops its transient session", async () => {
    const transient = { ...session, persisted: false, messageCount: 0 };
    const stop = deferred<Response>();
    const stopSession = vi.spyOn(api, "stop");
    const otherFetch = globalThis.fetch;
    vi.stubGlobal("fetch", (input: string, init?: RequestInit) => input.includes(`/sessions/${transient.id}/stop`) ? stop.promise : otherFetch(input, init));
    const app = await mountApp({
      selectedMachine: { id: "local", name: "Local", kind: "local", createdAt: "now", updatedAt: "now" },
      selectedWorkspace: workspace, selectedSession: transient, sessions: [transient],
    });
    Reflect.set(app, "shortcutConfig", { "core:session.delete": "mod+shift+d" });
    const invalidate = vi.fn<(change: PluginCatalogChange) => void>();
    const sidebar = vi.fn<SidebarPanelContributionV6["render"]>(() => html`<p>Cached sidebar</p>`);
    await registerSidebar(app, { id: "cached", title: "Cached", render: sidebar });
    sidebarButton(app, "Cached").click();
    await settle(app);
    const unsubscribe = sidebar.mock.lastCall?.[0].helpers.machine.onCatalogChange(invalidate);
    expect(unsubscribe).toBeDefined();

    try {
      const dispatch: unknown = Reflect.get(app, "onKeyDown");
      if (typeof dispatch !== "function") throw new Error("Expected keyboard dispatcher");
      const event = new KeyboardEvent("keydown", { key: "D", ctrlKey: true, shiftKey: true, cancelable: true });
      Reflect.apply(dispatch, app, [event]);
      expect(event.defaultPrevented).toBe(true);
      expect(stopSession).toHaveBeenCalledExactlyOnceWith(transient, "local");
      await settle(app);
      expect(invalidate).not.toHaveBeenCalled();

      stop.resolve(new Response(JSON.stringify({ stopped: true })));
      await vi.waitFor(() => { expect(invalidate).toHaveBeenCalledExactlyOnceWith({ kind: "sessions", sessionId: transient.id, cwds: [transient.cwd] }); });
    } finally {
      unsubscribe?.();
    }
  });

  it("ends a sidebar mount when it is replaced, its machine changes, or the app disconnects", async () => {
    const app = await mountApp({});
    const render = vi.fn<SidebarPanelContributionV6["render"]>(() => html`<p>Custom</p>`);
    await registerSidebar(app, { id: "custom", title: "Custom", render });
    const signal = () => {
      const context = render.mock.lastCall?.[0];
      const mount = context?.helpers.mountSignal;
      if (mount === undefined) throw new Error("Expected a sidebar mount signal");
      return mount;
    };
    sidebarButton(app, "Custom").click();
    await settle(app);
    const first = signal();
    app.requestUpdate();
    await settle(app);
    expect(first.aborted).toBe(false);

    patchState(app, { selectedMachine: { id: "remote", name: "Remote", kind: "remote", createdAt: "now", updatedAt: "now" } });
    await settle(app);
    expect(first.aborted).toBe(true);
    const second = signal();
    expect(second.aborted).toBe(false);

    sidebarButton(app, "Standard").click();
    await settle(app);
    expect(second.aborted).toBe(true);
    sidebarButton(app, "Custom").click();
    await settle(app);
    const third = signal();
    const shell: unknown = Reflect.get(app, "appShell");
    if (!(shell instanceof AppShellController)) throw new Error("Expected shell controller");
    shell.isDesktopSideBySideLayout = false;
    shell.isMobileNavigationLayout = true;
    app.requestUpdate();
    await settle(app);
    expect(third.aborted).toBe(true);
    const fourth = signal();
    expect(fourth.aborted).toBe(false);
    app.remove();
    expect(fourth.aborted).toBe(true);
  });

  it("moves a background row in its own scope, keeps the menu open, and never offers untracked removal", async () => {
    const background = { ...workspace, projectId: "background" };
    const feature = { ...background, id: "feature", label: "feature", isMain: false, removal: { actionLabel: "Remove", confirmation: "Remove?", precondition: "token" } };
    vi.spyOn(workspacesApi, "workspaces").mockResolvedValue([background, feature]);
    vi.spyOn(trustApi, "workspaceTrust").mockResolvedValue({ path: feature.path, decision: null, trusted: false });
    const order = deferred<{ ids: string[]; revision: number }>();
    vi.spyOn(navigationOrderPort, "load").mockReturnValue(order.promise);
    const save = vi.spyOn(navigationOrderPort, "save").mockResolvedValue({ ids: [workspace.id, "feature"], revision: 2 });
    const app = await mountApp({});
    await registerSidebar(app, { id: "custom", title: "Custom", render: ({ helpers }) => html`
      <button type="button" class="row-actions" @click=${(event: MouseEvent) => {
        if (event.currentTarget instanceof HTMLButtonElement) helpers.machine.navigationRows.openActions(
          { kind: "workspace", projectId: "background", workspaceId: "feature" }, event.currentTarget,
          { order: "host", signal: helpers.mountSignal ?? helpers.signal });
      }}>Actions</button>` });
    sidebarButton(app, "Custom").click();
    await settle(app);
    app.shadowRoot?.querySelector<HTMLButtonElement>(".row-actions")?.click();
    const menu = () => app.shadowRoot?.querySelector(".sidebar-row-actions navigation-row-menu")?.shadowRoot;
    await vi.waitFor(() => { expect(menu()?.querySelector(".workspace-menu-trust")).toBeTruthy(); });
    expect(menu()?.querySelector("[data-move]")).toBeNull();
    order.resolve({ ids: ["feature", workspace.id], revision: 1 });
    await vi.waitFor(() => {
      expect([...menu()?.querySelectorAll<HTMLButtonElement>("[data-move]") ?? []].map(({ disabled }) => disabled)).toEqual([true, false]);
    });
    expect(menu()?.querySelector(".danger")).toBeNull();
    const down = menu()?.querySelector<HTMLButtonElement>("[data-move]:not(:disabled)");
    if (down === null || down === undefined) throw new Error("Missing enabled move control");
    down.focus();
    down.click();
    await vi.waitFor(() => {
      expect(save).toHaveBeenCalledExactlyOnceWith({ kind: "workspaces", machineId: "local", projectId: "background" }, [workspace.id, "feature"], 1);
      expect(down.disabled).toBe(true);
      expect(menu()?.activeElement).toBe(menu()?.querySelector("[data-move]:not(:disabled)"));
    });
  });

  it("keeps a targeted archived chat and restores the complete list if Standard mounts during a scoped refresh", async () => {
    const archived = { ...session, archived: true, id: "archive/1" };
    const app = await mountApp({ selectedWorkspace: workspace, selectedSession: archived, sessions: [archived], mainView: "navigation" });
    await registerSidebar(app, { id: "custom", title: "Custom", deferArchivedSessions: true, render: () => html`<p>Custom</p>` });
    sidebarButton(app, "Custom").click();
    await settle(app);
    const controller: unknown = Reflect.get(app, "sessions");
    if (!(controller instanceof SessionController)) throw new Error("Expected session controller");
    const pending = deferred<SessionInfo[]>();
    const other = { ...archived, id: "archive/2" };
    const list = vi.spyOn(api, "sessions").mockReturnValueOnce(pending.promise).mockResolvedValue([archived, other]);
    const refresh = controller.refreshCurrentWorkspaceSessions();
    await vi.waitFor(() => { expect(list).toHaveBeenCalledExactlyOnceWith(workspace.path, "local", { archived: false, includeSessionId: archived.id }); });
    sidebarButton(app, "Standard").click();
    await settle(app);
    pending.resolve([archived]);
    await refresh;
    await vi.waitFor(() => {
      expect(list).toHaveBeenCalledTimes(2);
      expect(list).toHaveBeenLastCalledWith(workspace.path, "local");
      expect(Reflect.get(app, "state")).toMatchObject({ selectedSession: archived, sessions: [archived, other] });
    });
  });

  it("applies Standard's collapsed section to automatic selection only while Standard is shown", async () => {
    const app = await mountApp({ selectedWorkspace: workspace, sessions: [session] });
    await registerSidebar(app, { id: "custom", title: "Custom", render: () => html`<p>Custom</p>` });
    const toggle = sidebarRoot(app)?.querySelector<HTMLButtonElement>("#navigation-sessions [aria-controls='rows-sessions']");
    if (!toggle) throw new Error("Expected Sessions disclosure");
    toggle.click();
    await settle(app);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    const candidates = (): unknown => {
      const controller: unknown = Reflect.get(app, "sessions");
      const read: unknown = controller instanceof SessionController ? Reflect.get(controller, "automaticSessionCandidates") : undefined;
      if (typeof read !== "function") throw new Error("Expected automatic candidates");
      return Reflect.apply(read, undefined, [[session]]);
    };
    expect(candidates()).toEqual([]);
    sidebarButton(app, "Custom").click();
    await settle(app);
    expect(candidates()).toEqual([session]);
  });

  it("keeps selected and other machine activity visible when the mobile list is closed", async () => {
    const { app } = await mountMobileNavigationApp({
      mainView: "navigation",
      machines: [
        { id: "local", name: "Local", kind: "local", createdAt: "now", updatedAt: "now" },
        { id: "remote", name: "Remote", kind: "remote", createdAt: "now", updatedAt: "now" },
      ],
      machineStatusSnapshots: {
        local: machineStatusSnapshot({ machine: { "core:unread": true } }),
        remote: machineStatusSnapshot({ machine: { "core:intervention-required": true } }),
      },
    });
    await settle(app);
    expect(app.shadowRoot?.querySelector("machine-list")).toBeNull();
    const chip = app.shadowRoot?.querySelector("app-context-bar")?.shadowRoot?.querySelector(".machine-chip");
    expect(chip?.querySelector(".navigation-cue[data-unread]")).toBeTruthy();
    expect(chip?.querySelector(".other-machines-activity[data-needs-input]")).toBeTruthy();
    expect(chip?.getAttribute("aria-description")).toBe("Unread sessions on this machine · Needs input on other machines");
  });

  it("shows local project activity before a machine is selected", async () => {
    const project = { id: workspace.projectId, name: "Project", path: workspace.path, createdAt: "now" };
    const app = await mountApp({ projects: [project], machineStatusSnapshots: {
      local: machineStatusSnapshot({ projects: { [project.id]: { "core:intervention-required": true } } }),
    } });
    await settle(app);
    const row = sidebarRoot(app)?.querySelector("#navigation-projects .ui-nav-row");
    expect(row?.textContent).toContain(project.name);
    expect(row?.querySelector('[role="img"]')?.getAttribute("aria-label")).toBeTruthy();
  });

  it("falls back when the selected machine no longer offers the panel and restores it when available again", async () => {
    const app = await mountApp({});
    await registerSidebar(app, { id: "global", title: "Global", render: () => html`<p>Global panel</p>` });
    await registerSidebar(app, { id: "local", title: "Local only", render: () => html`<p>Local panel</p>` }, "local");
    sidebarButton(app, "Local only").click();
    await settle(app);
    expect(app.shadowRoot?.querySelector("aside p")?.textContent).toBe("Local panel");

    patchState(app, { selectedMachine: { id: "remote", name: "Remote", kind: "remote", createdAt: "now", updatedAt: "now" } });
    await settle(app);
    expect(sidebarButton(app, "Standard").getAttribute("aria-pressed")).toBe("true");
    expect(sidebarRoot(app)).toBeTruthy();

    patchState(app, { selectedMachine: undefined });
    await settle(app);
    expect(sidebarButton(app, "Local only").getAttribute("aria-pressed")).toBe("true");
    expect(app.shadowRoot?.querySelector("aside p")?.textContent).toBe("Local panel");
  });

  it("keeps Standard and the picker usable when a plugin throws while rendering", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const error = new Error("Broken panel");
    const app = await mountApp({});
    const render = vi.fn<SidebarPanelContributionV6["render"]>(() => { throw error; });
    await registerSidebar(app, { id: "broken", title: "Broken", render });
    sidebarButton(app, "Broken").click();
    await settle(app);
    expect(app.shadowRoot?.querySelector("aside [role=status]")).not.toBeNull();
    expect(app.shadowRoot?.querySelector('aside [role="region"][aria-label="Standard"] pi-web-bundled-standard-sidebar')).not.toBeNull();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("sidebar-test:broken"), error);
    expect(sidebarButton(app, "Standard").getAttribute("aria-pressed")).toBe("true");

    const failedContext = render.mock.lastCall?.[0];
    if (failedContext === undefined) throw new Error("Expected the failing panel to receive a context");
    const attempts = render.mock.calls.length;
    expect(failedContext.helpers.mountSignal?.aborted).toBe(true);
    await settle(app);
    expect(render).toHaveBeenCalledTimes(attempts);

    sidebarButton(app, "Standard").click();
    await settle(app);
    expect(app.shadowRoot?.querySelector("aside [role=status]")).toBeNull();
  });
});

describe("application rendering boundaries", () => {
  it("places sustained stale-chat feedback above the conversation, outside the composer, and hides it after recovery", async () => {
    vi.useFakeTimers();
    const app = await mountApp({ selectedWorkspace: workspace, selectedSession: session, sessions: [session], mainView: "chat", conversationSync: "stale" });
    await settle(app);
    const notice = app.shadowRoot?.querySelector("conversation-sync-notice");
    const layout = app.shadowRoot?.querySelector("conversation-layout");
    const composer = app.shadowRoot?.querySelector("prompt-editor");
    if (!(notice instanceof LitElement) || layout === null || layout === undefined) throw new Error("Expected conversation and notice");
    expect(notice.nextElementSibling).toBe(layout);
    expect(notice.parentElement).toBe(layout.parentElement);
    expect(app.shadowRoot?.querySelector(".composer-area conversation-sync-notice")).toBeNull();
    expect(notice.shadowRoot?.querySelector("[role], button")).toBeNull();
    await vi.advanceTimersByTimeAsync(2_000);
    await notice.updateComplete;
    expect(notice.shadowRoot?.textContent).toContain("Chat may be out of date.");
    patchState(app, { conversationSync: "checked" });
    await settle(app);
    expect(notice.shadowRoot?.querySelector("[role], button")).toBeNull();
    expect(app.shadowRoot?.querySelector("prompt-editor")).toBe(composer);
  });

  it("does not mount a restored mobile transcript until Chat is opened, and retains an already displayed chat across tabs", async () => {
    const app = new RenderOnlyApp();
    const shell: unknown = Reflect.get(app, "appShell");
    const controller: unknown = Reflect.get(app, "sessions");
    if (!(shell instanceof AppShellController) || !(controller instanceof SessionController)) throw new Error("Expected app controllers");
    shell.isMobileNavigationLayout = true;
    shell.isDesktopSideBySideLayout = false;
    const load = vi.spyOn(controller, "loadSelectedSession").mockResolvedValue(undefined);
    patchState(app, {
      selectedWorkspace: workspace, workspaces: [workspace], selectedSession: session, sessions: [session],
      mainView: "navigation", messages: [{ role: "assistant", parts: [{ type: "text", text: "Deferred transcript" }] }],
    });
    await registerStandardSidebar(app);
    document.body.append(app);
    await settle(app);
    expect(app.shadowRoot?.querySelector("chat-view")).toBeNull();
    expect(app.shadowRoot?.querySelector("prompt-editor")).toBeNull();
    expect(load).not.toHaveBeenCalled();
    expect(sidebarRoot(app)?.querySelector("#navigation-sessions")?.textContent).toContain("Current chat");

    const selectTab = async (title: string) => {
      const tab = app.shadowRoot?.querySelector("app-mobile-main-tabs")?.shadowRoot?.querySelector<HTMLButtonElement>(`.mobile-tabs button[title="${title}"]`);
      if (tab == null) throw new Error(`Expected ${title} tab`);
      tab.click();
      await settle(app);
    };
    await selectTab("Chat");
    const chat = app.shadowRoot?.querySelector("chat-view");
    expect(chat).toBeInstanceOf(ChatView);
    const editor = app.shadowRoot?.querySelector("prompt-editor");
    expect(editor).toBeInstanceOf(PromptEditor);
    await selectTab("Sessions");
    expect(app.shadowRoot?.querySelector("chat-view")).toBe(chat);
    expect(app.shadowRoot?.querySelector("prompt-editor")).toBe(editor);
    load.mockClear();

    // Another workspace's remembered selection must not reuse the old chat's
    // display permission while the user is still browsing the session list.
    patchState(app, { selectedSession: { ...session, id: "another-session" } });
    await settle(app);
    expect(app.shadowRoot?.querySelector("chat-view")).toBeNull();
    expect(load).not.toHaveBeenCalled();
  });

  it.each([true, false])("lets the list paint before loading visible restored Chat (initially mobile: %s)", async (mobile) => {
    const runFrame = manualAnimationFrames();
    const app = new RenderOnlyApp();
    const shell: unknown = Reflect.get(app, "appShell");
    const controller: unknown = Reflect.get(app, "sessions");
    if (!(shell instanceof AppShellController) || !(controller instanceof SessionController)) throw new Error("Expected app controllers");
    shell.isMobileNavigationLayout = mobile;
    shell.isDesktopSideBySideLayout = !mobile;
    let deferred = true;
    vi.spyOn(controller, "isChatLoadDeferred", "get").mockImplementation(() => deferred);
    const load = vi.spyOn(controller, "loadSelectedSession").mockImplementation(() => {
      deferred = false;
      app.requestUpdate();
      return Promise.resolve();
    });
    patchState(app, { selectedWorkspace: workspace, selectedSession: session, sessions: [session], mainView: "navigation" });
    await registerStandardSidebar(app);
    document.body.append(app);
    await settle(app);
    expect(app.shadowRoot?.querySelector("chat-view")).toBeNull();
    expect(app.shadowRoot?.querySelector("prompt-editor")).toBeNull();
    expect(sidebarRoot(app)?.querySelector("#navigation-sessions")?.textContent).toContain("Current chat");
    expect(load).not.toHaveBeenCalled();

    if (mobile) {
      runFrame();
      runFrame();
      expect(load).not.toHaveBeenCalled();
      shell.isMobileNavigationLayout = false;
      shell.isDesktopSideBySideLayout = true;
      app.requestUpdate();
      await settle(app);
    }
    expect(app.shadowRoot?.querySelector('[role="status"]')?.textContent).toBe("Loading conversation…");
    runFrame();
    await settle(app);
    // rAF callbacks run before paint: the first frame must not begin Chat work.
    expect(load).not.toHaveBeenCalled();
    expect(app.shadowRoot?.querySelector("chat-view")).toBeNull();
    runFrame();
    await settle(app);
    expect(load).toHaveBeenCalledOnce();
    expect(app.shadowRoot?.querySelector("chat-view")).toBeInstanceOf(ChatView);
  });

  it("focuses the composer after its deferred mount without waiting for the transcript response", async () => {
    const runFrame = manualAnimationFrames();
    const app = new RenderOnlyApp();
    const shell: unknown = Reflect.get(app, "appShell");
    const controller: unknown = Reflect.get(app, "sessions");
    if (!(shell instanceof AppShellController) || !(controller instanceof SessionController)) throw new Error("Expected app controllers");
    shell.isMobileNavigationLayout = true;
    shell.isDesktopSideBySideLayout = false;
    let deferred = true;
    vi.spyOn(controller, "isChatLoadDeferred", "get").mockImplementation(() => deferred);
    vi.spyOn(controller, "loadSelectedSession").mockImplementation(() => {
      deferred = false;
      app.requestUpdate();
      return Promise.resolve();
    });
    patchState(app, { selectedWorkspace: workspace, selectedSession: session, mainView: "navigation" });
    document.body.append(app);
    await settle(app);
    const focus: unknown = Reflect.get(app, "openChatAndFocusComposer");
    if (typeof focus !== "function") throw new Error("Expected Chat navigation action");
    Reflect.apply(focus, app, []);
    await settle(app);
    runFrame();
    await settle(app);
    expect(app.shadowRoot?.querySelector("prompt-editor")).toBeNull();
    runFrame();
    await settle(app);
    const editor = app.shadowRoot?.querySelector("prompt-editor");
    expect(editor).toBeInstanceOf(PromptEditor);
    expect(deepActiveElement(document)).toBe(editor?.shadowRoot?.querySelector(".cm-content"));
  });

  it.each([
    ["no composer is mounted", undefined],
    ["the reused composer was disabled", { ...session, archived: true }],
  ] as const)("focuses a started session's composer in the installed app when %s", async (_case, previous) => {
    const app = new RenderOnlyApp();
    const shell: unknown = Reflect.get(app, "appShell");
    const controller: unknown = Reflect.get(app, "sessions");
    if (!(shell instanceof AppShellController) || !(controller instanceof SessionController)) throw new Error("Expected app controllers");
    // The installed app does not auto-focus after scroll transitions; only the
    // explicit start request can focus the new composer.
    shell.isPwaDisplayMode = true;
    const backendStart = new Promise<SessionInfo>(() => undefined);
    if (!Reflect.set(controller, "api", { startSession: () => backendStart })) throw new Error("Could not stub session start API");
    patchState(app, { selectedWorkspace: workspace, workspaces: [workspace], sessions: previous === undefined ? [] : [previous], selectedSession: previous, mainView: "chat" });
    document.body.append(app);
    await settle(app);
    const previousEditor = app.shadowRoot?.querySelector<PromptEditor>("prompt-editor") ?? undefined;
    expect(previousEditor?.disabled).toBe(previous === undefined ? undefined : true);
    // Browsers cannot focus non-editable CodeMirror content; happy-dom can, so
    // record editability at the moment focus arrives.
    const editableAtFocus: (string | null)[] = [];
    app.shadowRoot?.addEventListener("focusin", (event) => {
      const target = event.composedPath()[0];
      if (target instanceof HTMLElement && target.classList.contains("cm-content")) editableAtFocus.push(target.getAttribute("contenteditable"));
    });

    const start: unknown = Reflect.get(app, "startSessionAndOpenChat");
    if (typeof start !== "function") throw new Error("Expected session start action");
    Reflect.apply(start, app, []);
    await settle(app);

    const editor = app.shadowRoot?.querySelector("prompt-editor");
    expect(editor).toBeInstanceOf(PromptEditor);
    if (previousEditor !== undefined) expect(editor).toBe(previousEditor);
    expect(deepActiveElement(document)).toBe(editor?.shadowRoot?.querySelector(".cm-content"));
    expect(editableAtFocus).toEqual(["true"]);
  });

  it.each(["hide", "disconnect"] as const)("cancels scheduled Chat loading when the shell changes before paint: %s", async (action) => {
    const runFrame = manualAnimationFrames();
    const app = new RenderOnlyApp();
    const shell: unknown = Reflect.get(app, "appShell");
    const controller: unknown = Reflect.get(app, "sessions");
    if (!(shell instanceof AppShellController) || !(controller instanceof SessionController)) throw new Error("Expected app controllers");
    shell.isMobileNavigationLayout = true;
    shell.isDesktopSideBySideLayout = false;
    vi.spyOn(controller, "isChatLoadDeferred", "get").mockReturnValue(true);
    const load = vi.spyOn(controller, "loadSelectedSession").mockResolvedValue(undefined);
    patchState(app, { selectedWorkspace: workspace, selectedSession: session, mainView: "chat" });
    document.body.append(app);
    await settle(app);
    runFrame();
    if (action === "disconnect") app.remove();
    else {
      patchState(app, { mainView: "navigation" });
      await settle(app);
    }
    runFrame();
    expect(load).not.toHaveBeenCalled();
  });

  it.each(["chat", "workspace"] as const)("collapses a wide workspace panel to Chat and restores three columns from %s", async (mainView) => {
    const app = await mountApp({ selectedWorkspace: workspace, workspaces: [workspace], mainView }, () => html`<p>Tool content</p>`);
    const shell: unknown = Reflect.get(app, "appShell");
    if (!(shell instanceof AppShellController)) throw new Error("Expected shell controller");
    shell.isDesktopSideBySideLayout = true;
    shell.isMobileNavigationLayout = false;
    app.requestUpdate();
    await settle(app);
    const layout = () => app.shadowRoot?.querySelector(".shell");
    const panelButton = (label: string) => panelToggle(app, label);
    const tabs = () => [...app.shadowRoot?.querySelector("app-mobile-main-tabs")?.shadowRoot?.querySelectorAll<HTMLButtonElement>(".mobile-tabs button") ?? []];
    expect(layout()?.classList.contains("two-column-layout")).toBe(false);
    expect(tabs().map((button) => button.title)).not.toContain("Chat");
    const collapse = panelButton("Collapse workspace panel");
    expect(collapse.closest("header")).not.toBeNull();
    collapse.focus();
    collapse.click();
    await settle(app);
    expect(layout()?.classList.contains("two-column-layout")).toBe(true);
    expect(deepActiveElement(document)).toBe(panelButton("Expand workspace panel"));
    expect(tabs().find((button) => button.title === "Chat")?.classList.contains("selected")).toBe(true);
    tabs().find((button) => button.title === "Test")?.click();
    await settle(app);
    expect(layout()?.classList.contains("workspace-view")).toBe(true);
    expect(tabs().find((button) => button.title === "Test")?.classList.contains("selected")).toBe(true);
    expect(app.shadowRoot?.querySelector("workspace-panel")?.shadowRoot?.querySelector("header")).toBeNull();
    expect(app.shadowRoot?.querySelector("workspace-panel")?.shadowRoot?.textContent).toContain("Tool content");
    tabs().find((button) => button.title === "Chat")?.click();
    await settle(app);
    expect(layout()?.classList.contains("chat-view")).toBe(true);
    const expand = panelButton("Expand workspace panel");
    expand.focus();
    expand.click();
    await settle(app);
    expect(layout()?.classList.contains("two-column-layout")).toBe(false);
    expect(tabs().map((button) => button.title)).not.toContain("Chat");
    expect(app.shadowRoot?.querySelector("workspace-panel")?.shadowRoot?.textContent).toContain("Tool content");
    expect(app.shadowRoot?.querySelector("workspace-panel")?.shadowRoot?.querySelector("header")).not.toBeNull();
  });

  it.each([false, true])("uses only the shared tool tabs in a narrow layout (mobile: %s)", async (mobile) => {
    const app = await mountApp({ selectedWorkspace: workspace, workspaces: [workspace], mainView: "workspace" }, () => html`<p>Tool content</p>`);
    const shell: unknown = Reflect.get(app, "appShell");
    if (!(shell instanceof AppShellController)) throw new Error("Expected shell controller");
    shell.isDesktopSideBySideLayout = false;
    shell.isMobileNavigationLayout = mobile;
    app.requestUpdate();
    await settle(app);

    expect(app.shadowRoot?.querySelector("app-mobile-main-tabs")?.shadowRoot?.querySelector('button[title="Test"]')).not.toBeNull();
    expect(app.shadowRoot?.querySelector("workspace-panel")?.shadowRoot?.querySelector("header")).toBeNull();
    expect(app.shadowRoot?.querySelector("workspace-panel")?.shadowRoot?.textContent).toContain("Tool content");
  });

  it("moves navigation collapse and expand actions between top bars without leaving buttons in resize rails", async () => {
    const app = await mountApp({ selectedWorkspace: workspace, workspaces: [workspace], mainView: "chat" });
    const shell: unknown = Reflect.get(app, "appShell");
    if (!(shell instanceof AppShellController)) throw new Error("Expected shell controller");
    shell.isDesktopSideBySideLayout = true;
    shell.isMobileNavigationLayout = false;
    app.requestUpdate();
    await settle(app);

    const collapse = panelToggle(app, "Collapse navigation panel");
    expect(collapse.closest("header")).not.toBeNull();
    collapse.focus();
    collapse.click();
    await settle(app);
    const expand = panelToggle(app, "Expand navigation panel");
    expect(expand.getAttribute("aria-expanded")).toBe("false");
    expect(deepActiveElement(document)).toBe(expand);
    expect(app.shadowRoot?.querySelector("app-mobile-main-tabs")?.hasAttribute("panel-controls")).toBe(true);
    expand.click();
    await settle(app);
    expect(deepActiveElement(document)).toBe(panelToggle(app, "Collapse navigation panel"));
    expect(panelToggle(app, "Collapse navigation panel").getAttribute("aria-expanded")).toBe("true");
    for (const edge of app.shadowRoot?.querySelectorAll("app-panel-edge-control") ?? []) {
      expect(edge.shadowRoot?.querySelector("button")).toBeNull();
      expect(edge.shadowRoot?.querySelector('[role="separator"]')).not.toBeNull();
    }
  });

  it("reactively filters navigation at both layout boundaries without losing hidden pins", async () => {
    let width = 1181;
    const originalMatchMedia = window.matchMedia.bind(window);
    const media = new Map<string, MediaQueryList>();
    const matches = (query: string) => query === "(min-width: 1181px)" ? width > 1180
      : query === "(max-width: 760px)" ? width <= 760 : false;
    vi.spyOn(window, "matchMedia").mockImplementation((query) => {
      let result = media.get(query);
      if (result === undefined) {
        result = originalMatchMedia(query);
        vi.spyOn(result, "matches", "get").mockImplementation(() => matches(query));
        media.set(query, result);
      }
      return result;
    });
    const app = await mountApp({ selectedWorkspace: workspace, workspaces: [workspace], mainView: "chat" }, () => html`<p>Tool</p>`);
    await settle(app);
    app.shadowRoot?.querySelector("workspace-panel")?.shadowRoot?.querySelector<HTMLButtonElement>('button[aria-label="Navigation"]')?.click();
    await settle(app);
    const dialog = app.shadowRoot?.querySelector<NavigationDialog>("navigation-dialog");
    if (dialog == null) throw new Error("Expected open navigation");
    const destinations = () => dialog.tabs.map((tab) => tab.id);
    const tabIds = () => [...app.shadowRoot?.querySelector("app-mobile-main-tabs")?.shadowRoot?.querySelectorAll<HTMLButtonElement>('.mobile-tabs button') ?? []].map((button) => button.title);
    const resize = async (next: number) => {
      const previous = new Map([...media].map(([query]) => [query, matches(query)]));
      width = next;
      for (const [query, list] of media) {
        if (previous.get(query) !== matches(query)) list.dispatchEvent(Object.assign(new Event("change"), { matches: matches(query) }));
      }
      await settle(app);
      expect(app.shadowRoot?.querySelector("navigation-dialog")).toBe(dialog);
    };
    expect(destinations()).toEqual(["render-test:panel"]);
    expect(dialog.selectedTab).toBe("render-test:panel");
    expect(dialog.shadowRoot?.querySelector('.destination-button[aria-pressed="true"]')?.textContent).toBe("Test");
    expect(tabIds()).not.toContain("Chat");
    expect(dialog.pinUniverse).toEqual(["navigation", "chat", "render-test:panel"]);
    for (const [next, expected] of [
      [1180, ["chat", "render-test:panel"]],
      [761, ["chat", "render-test:panel"]],
      [760, ["navigation", "chat", "render-test:panel"]],
      [761, ["chat", "render-test:panel"]],
      [1181, ["render-test:panel"]],
    ] as const) {
      await resize(next);
      expect(destinations()).toEqual(expected);
      expect(dialog.selectedTab).toBe(next > 1180 ? "render-test:panel" : "chat");
      const labels: Record<string, string> = { navigation: "Sessions", chat: "Chat", "render-test:panel": "Test" };
      expect(tabIds()).toEqual([...expected.map((id) => labels[id]), "Navigation"]);
      expect(loadNavigationPreferences().pinnedIds).toEqual([]);
    }
    const search = dialog.shadowRoot?.querySelector("input");
    if (search == null) throw new Error("Expected search");
    search.value = "Test";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    await settle(app);
    dialog.shadowRoot?.querySelector<HTMLButtonElement>('button[aria-label="Pin Test"]')?.click();
    await settle(app);
    expect(loadNavigationPreferences().pinnedIds).toEqual(["navigation", "chat"]);
    await resize(760);
    expect(loadNavigationPreferences().pinnedIds).toEqual(["navigation", "chat"]);
    expect(tabIds()).toEqual(["Sessions", "Chat", "Navigation"]);
    search.value = "";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    await settle(app);
    dialog.shadowRoot?.querySelector<HTMLButtonElement>('button[aria-label="Pin Chat"]')?.click();
    await settle(app);
    await resize(1181);
    dialog.shadowRoot?.querySelector<HTMLButtonElement>('button[aria-label="Pin Test"]')?.click();
    await settle(app);
    expect(loadNavigationPreferences().pinnedIds).toEqual(["navigation", "render-test:panel"]);
    await resize(760);
    expect(tabIds()).toEqual(["Sessions", "Test", "Navigation"]);
  });
  it.each([
    { mobile: true, desktop: false, view: "chat", pins: ["navigation"], selected: true },
    { mobile: true, desktop: false, view: "chat", pins: ["chat"], selected: false },
    { mobile: true, desktop: false, view: "chat", pins: [], selected: false },
    { mobile: false, desktop: false, view: "navigation", pins: ["chat"], selected: false },
    { mobile: false, desktop: true, view: "chat", pins: ["navigation"], selected: false },
  ] as const)("highlights only available hidden mobile destinations: %j", async ({ mobile, desktop, view, pins, selected }) => {
    saveNavigationPreferences({ pinnedIds: [...pins], mobileCollapsed: false });
    const app = await mountApp({ mainView: view });
    const shell: unknown = Reflect.get(app, "appShell");
    if (!(shell instanceof AppShellController)) throw new Error("Expected shell controller");
    shell.isMobileNavigationLayout = mobile;
    shell.isDesktopSideBySideLayout = desktop;
    app.requestUpdate();
    await settle(app);
    const menu = app.shadowRoot?.querySelector("app-mobile-main-tabs")?.shadowRoot?.querySelector('button[aria-label="Navigation"]');
    expect(menu).not.toBeNull();
    expect(menu?.classList.contains("selected")).toBe(selected);
  });

  it.each([
    { desktop: true, collapsed: false },
    { desktop: false, collapsed: false },
    { desktop: false, collapsed: true },
  ])("does not select or highlight a fallback for unavailable destinations: %j", async ({ desktop, collapsed }) => {
    saveNavigationPreferences({ pinnedIds: ["chat"], mobileCollapsed: collapsed });
    const app = await mountApp({ selectedWorkspace: workspace, workspaces: [workspace], mainView: "workspace", workspaceTool: "render-test:panel" }, () => html`<p>Remembered content</p>`);
    const shell: unknown = Reflect.get(app, "appShell");
    if (!(shell instanceof AppShellController)) throw new Error("Expected shell controller");
    shell.isDesktopSideBySideLayout = desktop;
    shell.isMobileNavigationLayout = !desktop;
    for (const tool of ["missing:panel", "unknown-alias"]) {
      window.history.replaceState(null, "", `/?view=workspace&tool=${encodeURIComponent(tool)}`);
      app.requestUpdate();
      await settle(app);
      const panel = app.shadowRoot?.querySelector("workspace-panel");
      expect(panel?.shadowRoot?.textContent).toContain(`Workspace panel unavailable: ${tool}`);
      expect(panel?.shadowRoot?.querySelector(".panel-content")).toBeNull();
      const surface = app.shadowRoot?.querySelector(desktop ? "workspace-panel" : collapsed ? "app-context-bar" : "app-mobile-main-tabs");
      const menu = surface?.shadowRoot?.querySelector<HTMLButtonElement>('button[aria-label="Navigation"]');
      expect(menu).not.toBeNull();
      expect(menu?.classList.contains("selected")).toBe(false);
      expect(surface?.shadowRoot?.querySelector('button[aria-pressed="true"]')).toBeNull();
      menu?.click();
      await settle(app);
      const dialog = app.shadowRoot?.querySelector<NavigationDialog>("navigation-dialog");
      expect(dialog?.selectedTab).toBeUndefined();
      expect(dialog?.shadowRoot?.querySelector('.destination-button[aria-pressed="true"]')).toBeNull();
      dialog?.shadowRoot?.querySelector<HTMLButtonElement>('button[aria-label="Close"]')?.click();
      await settle(app);
      expect(new URLSearchParams(window.location.search).get("tool")).toBe(tool);
    }
  });

  it.each(["chat", "workspace"] as const)("collapsed mobile navigation selects the visible destination, not the remembered tool: %s", async (mainView) => {
    saveNavigationPreferences({ pinnedIds: ["chat"], mobileCollapsed: true });
    const app = await mountApp({ selectedWorkspace: workspace, workspaces: [workspace], mainView, workspaceTool: "render-test:panel" }, () => html`<p>Tool content</p>`);
    const shell: unknown = Reflect.get(app, "appShell");
    if (!(shell instanceof AppShellController)) throw new Error("Expected shell controller");
    shell.isDesktopSideBySideLayout = false;
    shell.isMobileNavigationLayout = true;
    app.requestUpdate();
    await settle(app);
    const menu = app.shadowRoot?.querySelector("app-context-bar")?.shadowRoot?.querySelector<HTMLButtonElement>('button[aria-label="Navigation"]');
    expect(menu?.classList.contains("selected")).toBe(true);
    menu?.click();
    await settle(app);
    const dialog = app.shadowRoot?.querySelector<NavigationDialog>("navigation-dialog");
    expect(dialog?.selectedTab).toBe(mainView === "workspace" ? "render-test:panel" : "chat");
    expect(dialog?.shadowRoot?.querySelector('.destination-button[aria-pressed="true"]')?.textContent).toBe(mainView === "workspace" ? "Test" : "Chat");
  });

  it("selects workspace tools from Navigation without confusing tool IDs with views", async () => {
    const app = await mountApp({ selectedWorkspace: workspace, workspaces: [workspace], mainView: "chat" }, () => html`<p>Tool content</p>`);
    await settle(app);
    app.shadowRoot?.querySelector("app-mobile-main-tabs")?.shadowRoot?.querySelector<HTMLButtonElement>('button[aria-label="Navigation"]')?.click();
    await settle(app);
    const dialog = app.shadowRoot?.querySelector<NavigationDialog>("navigation-dialog");
    const tool = [...dialog?.shadowRoot?.querySelectorAll<HTMLButtonElement>(".destination-button") ?? []].find((button) => button.textContent === "Test");
    expect(tool).toBeDefined();
    tool?.click();
    await settle(app);
    expect(Reflect.get(app, "state")).toMatchObject({ mainView: "workspace", workspaceTool: "render-test:panel" });
    expect(new URLSearchParams(window.location.search).get("tool")).toBe("render-test:panel");
    expect(app.shadowRoot?.querySelector("navigation-dialog")).toBeNull();
  });

  it("opens Navigation through Actions and restores the pre-palette focus on Escape", async () => {
    const originalFocus = document.createElement("button");
    document.body.append(originalFocus);
    originalFocus.focus();
    const app = await mountApp({ actionPaletteOpen: true }, () => html``);
    Reflect.set(app, "shortcutConfig", { "app.navigation.open": "mod+shift+n" });
    await settle(app);
    const palette = app.shadowRoot?.querySelector<ActionPalette>("action-palette");
    const action = palette?.actions.find((candidate) => candidate.id === "app.navigation.open");
    expect(action?.title).toBe("Open Navigation");
    expect(action?.shortcut).toBe("mod+shift+n");
    const button = [...palette?.shadowRoot?.querySelectorAll<HTMLButtonElement>(".options button") ?? []].find((candidate) => candidate.textContent.includes("Open Navigation"));
    expect(button).toBeDefined();
    button?.click();
    await settle(app);
    expect(app.shadowRoot?.querySelector("action-palette")).toBeNull();
    const dialog = app.shadowRoot?.querySelector<NavigationDialog>("navigation-dialog");
    expect(dialog).toBeInstanceOf(NavigationDialog);
    expect(deepActiveElement(document)).toBe(dialog?.shadowRoot?.querySelector("input"));
    deepActiveElement(document)?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, composed: true }));
    await settle(app);
    expect(app.shadowRoot?.querySelector("navigation-dialog")).toBeNull();
    expect(deepActiveElement(document)).toBe(originalFocus);
  });
  it("updates shared tabs from pin controls without changing selected content, and reloads preferences", async () => {
    const app = await mountApp({ selectedWorkspace: workspace, workspaces: [workspace], workspaceTool: "render-test:panel", mainView: "workspace" }, () => html`<p>Selected tool content</p>`);
    await settle(app);
    const workspacePanel = app.shadowRoot?.querySelector("workspace-panel");
    const open = app.shadowRoot?.querySelector("app-mobile-main-tabs")?.shadowRoot?.querySelector<HTMLButtonElement>('button[aria-label="Navigation"]');
    expect(open).not.toBeNull();
    expect(workspacePanel?.shadowRoot?.querySelector("header")).toBeNull();
    expect(open?.querySelector("svg")).not.toBeNull();
    expect(open?.classList.contains("selected")).toBe(false);
    const tabStrip = app.shadowRoot?.querySelector("app-mobile-main-tabs");
    expect(tabStrip?.shadowRoot?.querySelector(".mobile-tabs > button:last-child")?.getAttribute("aria-label")).toBe("Navigation");
    expect(tabStrip?.shadowRoot?.querySelector('button[aria-label="Navigation"]')?.classList.contains("selected")).toBe(false);
    open?.click();
    await settle(app);
    const dialog = app.shadowRoot?.querySelector("navigation-dialog");
    if (!(dialog instanceof NavigationDialog)) throw new Error("Expected Navigation dialog");
    dialog.shadowRoot?.querySelector<HTMLButtonElement>('button[aria-label="Pin Test"]')?.click();
    await settle(app);
    expect(open?.classList.contains("selected")).toBe(true);
    expect(tabStrip?.shadowRoot?.querySelector('button[aria-label="Navigation"]')?.classList.contains("selected")).toBe(true);
    expect(open?.hasAttribute("aria-expanded")).toBe(false);
    expect(open?.getAttribute("aria-label")).toBe("Navigation");
    expect(workspacePanel?.shadowRoot?.querySelector('button[title="Test"]')).toBeNull();
    expect(app.shadowRoot?.querySelector("app-mobile-main-tabs")?.shadowRoot?.querySelector('button[title="Test"]')).toBeNull();
    expect(workspacePanel?.shadowRoot?.querySelector(".panel-content")?.textContent).toContain("Selected tool content");
    expect(loadNavigationPreferences().pinnedIds).toEqual(["navigation", "chat"]);
    expect(dialog.shadowRoot?.querySelector('button[aria-label="Pin Test"]')).not.toBeNull();
    dialog.shadowRoot?.querySelector<HTMLButtonElement>('button[aria-label="Pin Test"]')?.click();
    await settle(app);
    expect(open?.classList.contains("selected")).toBe(false);
    expect(tabStrip?.shadowRoot?.querySelector('button[aria-label="Navigation"]')?.classList.contains("selected")).toBe(false);
    expect(tabStrip?.shadowRoot?.querySelector('button[title="Test"]')?.classList.contains("selected")).toBe(true);
    expect(workspacePanel?.shadowRoot?.querySelector(".panel-content")?.textContent).toContain("Selected tool content");
    document.body.replaceChildren();
    const reloaded = await mountApp({});
    await settle(reloaded);
    expect(Reflect.get(reloaded, "navigationPreferences")).toEqual(loadNavigationPreferences());
  });

  it("runs custom chat jump shortcuts only while the transcript is visible", async () => {
    const { app } = await mountMobileNavigationApp({ selectedWorkspace: workspace, selectedSession: session, sessions: [session], mainView: "chat" });
    const transcript = app.shadowRoot?.querySelector("chat-view")?.shadowRoot?.querySelector<HTMLElement>(".chat");
    if (!transcript) throw new Error("Expected transcript scroller");
    Object.defineProperty(transcript, "scrollHeight", { value: 1000 });
    transcript.scrollTop = 300;
    Reflect.set(app, "shortcutConfig", { "app.chat.jump-to-top": "mod+up", "app.chat.jump-to-end": "mod+down" });
    // The render-only fixture skips connection to the global keyboard listener.
    const dispatch: unknown = Reflect.get(app, "onKeyDown");
    if (typeof dispatch !== "function") throw new Error("Expected keyboard dispatcher");
    const press = (key: string) => {
      const event = new KeyboardEvent("keydown", { key, ctrlKey: true, cancelable: true });
      Reflect.apply(dispatch, app, [event]);
      return event.defaultPrevented;
    };

    expect(press("ArrowUp")).toBe(true);
    expect(transcript.scrollTop).toBe(0);
    expect(press("ArrowDown")).toBe(true);
    expect(transcript.scrollTop).toBe(1000);

    patchState(app, { mainView: "navigation" });
    await settle(app);
    expect(transcript.isConnected).toBe(true);
    expect(press("ArrowUp")).toBe(false);
    expect(transcript.scrollTop).toBe(1000);
  });

  it("leaves the mobile composer for Sessions and focuses the active tab with w t", async () => {
    const { app } = await mountMobileNavigationApp({ selectedWorkspace: workspace, selectedSession: session, sessions: [session], mainView: "chat" });
    const editor = promptEditor(app);
    const frame = manualAnimationFrames();
    editor.replaceText("unfinished");
    editor.view?.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, composed: true, cancelable: true }));
    await settle(app);
    frame();
    await settle(app);
    const root = sidebarRoot(app);
    expect(root?.activeElement?.closest("#navigation-sessions")).toBeTruthy();
    expect(editor.view?.state.doc.toString()).toBe("unfinished");
    const dispatch: unknown = Reflect.get(app, "onKeyDown");
    if (typeof dispatch !== "function") throw new Error("Expected keyboard dispatcher");
    for (const key of ["w", "t"]) Reflect.apply(dispatch, app, [new KeyboardEvent("keydown", { key, cancelable: true })]);
    expect(deepActiveElement(document)).toBe(namedButton(app.shadowRoot?.querySelector("app-mobile-main-tabs")?.shadowRoot, "Sessions"));
  });

  it.each([false, true])("restores the same destination after reordering while Navigation is open (desktop=%s)", async (desktop) => {
    saveNavigationPreferences({ pinnedIds: [], orderedIds: ["render-test:panel", "other:panel"], mobileCollapsed: false });
    const app = await mountApp({ selectedWorkspace: workspace, mainView: "workspace", workspaceTool: "other:panel" }, () => html`<p>Test content</p>`);
    const registry: unknown = Reflect.get(app, "plugins");
    const shell: unknown = Reflect.get(app, "appShell");
    if (!(registry instanceof PluginRegistry) || !(shell instanceof AppShellController)) throw new Error("Expected app controllers");
    await registry.register({ id: "other", plugin: { apiVersion: 4, name: "Other", activate: () => ({ contributions: {
      workspacePanels: [{ id: "panel", title: "Other", order: 100, render: () => html`<p>Other content</p>` }],
    } }) } });
    shell.isMobileNavigationLayout = !desktop;
    shell.isDesktopSideBySideLayout = desktop;
    app.requestUpdate();
    await settle(app);
    const strip = app.shadowRoot?.querySelector<WorkspacePanel | AppMobileMainTabs>(desktop ? "workspace-panel" : "app-mobile-main-tabs");
    const opener = namedButton(strip?.shadowRoot, "Test");
    opener.focus();
    // Like the keyboard shortcut, this opens Navigation without focusing its menu button.
    strip?.onShowNavigation?.();
    await settle(app);
    const dialog = app.shadowRoot?.querySelector<NavigationDialog>("navigation-dialog");
    const move = namedButton(dialog?.shadowRoot, "Move Test down");
    expect(move.disabled).toBe(false);
    move.click();
    await settle(app);
    expect(dialog?.tabs.slice(0, 2).map((tab) => tab.id)).toEqual(["other:panel", "render-test:panel"]);
    namedButton(dialog?.shadowRoot, "Close").click();
    await settle(app);

    expect(deepActiveElement(document)).toBe(namedButton(strip?.shadowRoot, "Test"));
    expect(namedButton(strip?.shadowRoot, "Test")).toBe(opener);
    opener.click();
    await settle(app);
    expect(Reflect.get(app, "state")).toMatchObject({ mainView: "workspace", workspaceTool: "render-test:panel" });
    expect(app.shadowRoot?.querySelector("workspace-panel")?.shadowRoot?.querySelector(".panel-content")?.textContent).toContain("Test content");
  });

  it.each(["read", "write"] as const)("keeps failed navigation edits through reopening and retries them after blocked %s recovers", async (blocked) => {
    const initial = { pinnedIds: [], mobileCollapsed: false };
    saveNavigationPreferences(initial);
    const { app } = await mountMobileNavigationApp({ mainView: "chat" });
    const strip = app.shadowRoot?.querySelector<AppMobileMainTabs>("app-mobile-main-tabs");
    namedButton(strip?.shadowRoot, "Navigation").click();
    await settle(app);
    const dialog = app.shadowRoot?.querySelector<NavigationDialog>("navigation-dialog");
    if (dialog == null) throw new Error("Expected navigation dialog");
    const unrelatedErrors = reportBrowserError({}, { kind: "global" }, "Unrelated failure");
    patchState(app, { browserErrors: unrelatedErrors });
    const storage = localStorage;
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => { if (blocked === "read") throw new Error("Storage blocked"); return storage.getItem(key); },
      setItem: () => { throw new Error("Storage blocked"); },
      clear: () => { storage.clear(); },
    });
    namedButton(dialog.shadowRoot, "Move Chat up").click();
    await settle(app);
    namedButton(dialog.shadowRoot, "Pin Sessions").click();
    await settle(app);
    const changed = { ...initial, orderedIds: ["chat", "navigation"], pinnedIds: ["chat"] };
    expect(dialog.preferences).toEqual(changed);
    expect(strip?.tabs.map((tab) => tab.id)).toEqual(["chat"]);
    expect(loadNavigationPreferences(storage)).toEqual(initial);
    expect(dialog.preferencesSaveFailed).toBe(true);
    expect(dialog.shadowRoot?.querySelector("modal-surface [role=alert]")).not.toBeNull();
    expect(dialog.shadowRoot?.querySelector(".list-reorder-status")?.textContent).toBe("");
    namedButton(dialog.shadowRoot, "Close").click();
    await settle(app);
    namedButton(strip?.shadowRoot, "Navigation").click();
    await settle(app);
    const reopened = app.shadowRoot?.querySelector<NavigationDialog>("navigation-dialog");
    expect(reopened?.preferencesSaveFailed).toBe(true);
    expect(reopened?.preferences).toEqual(changed);
    vi.stubGlobal("localStorage", storage);
    // A different field retries every pending edit, including the earlier order.
    namedButton(reopened?.shadowRoot, "Collapsed").click();
    await settle(app);
    expect(loadNavigationPreferences()).toEqual({ ...changed, mobileCollapsed: true });
    expect(reopened?.preferencesSaveFailed).toBe(false);
    expect(reopened?.shadowRoot?.querySelector("[role=alert]")).toBeNull();
    expect(Reflect.get(app, "state")).toMatchObject({ browserErrors: unrelatedErrors });
  });

  it("saves only edited fields from a stale tab, including an explicit reset of an unseen order", async () => {
    const { app } = await mountMobileNavigationApp();
    namedButton(app.shadowRoot?.querySelector("app-mobile-main-tabs")?.shadowRoot, "Navigation").click();
    await settle(app);
    const dialog = app.shadowRoot?.querySelector<NavigationDialog>("navigation-dialog");
    if (dialog == null) throw new Error("Expected navigation dialog");
    // Another tab reorders after this app loaded its default snapshot.
    const external = { pinnedIds: [], orderedIds: ["chat", "navigation"], mobileCollapsed: false };
    saveNavigationPreferences(external);
    namedButton(dialog.shadowRoot, "Collapsed").click();
    await settle(app);
    namedButton(dialog.shadowRoot, "Pin Sessions").click();
    await settle(app);
    expect(loadNavigationPreferences()).toEqual({ ...external, pinnedIds: ["chat"], mobileCollapsed: true });
    expect(dialog.preferences.orderedIds).toBeUndefined();
    namedButton(dialog.shadowRoot, "Reset order").click();
    await settle(app);
    expect(loadNavigationPreferences()).toEqual({ pinnedIds: ["chat"], mobileCollapsed: true });
  });

  it("retries a failed explicit reset without overwriting another tab's unrelated preferences", async () => {
    const { app } = await mountMobileNavigationApp();
    namedButton(app.shadowRoot?.querySelector("app-mobile-main-tabs")?.shadowRoot, "Navigation").click();
    await settle(app);
    const dialog = app.shadowRoot?.querySelector<NavigationDialog>("navigation-dialog");
    if (dialog == null) throw new Error("Expected navigation dialog");
    saveNavigationPreferences({ pinnedIds: [], orderedIds: ["chat", "navigation"], mobileCollapsed: false });
    const storage = localStorage;
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => storage.getItem(key),
      setItem: () => { throw new Error("Storage blocked"); },
      clear: () => { storage.clear(); },
    });
    namedButton(dialog.shadowRoot, "Reset order").click();
    await settle(app);
    expect(dialog.preferencesSaveFailed).toBe(true);
    vi.stubGlobal("localStorage", storage);
    // Pins change elsewhere while our reset is pending. Retry must preserve them.
    saveNavigationPreferences({ pinnedIds: ["chat"], orderedIds: ["chat", "navigation"], mobileCollapsed: false });
    namedButton(dialog.shadowRoot, "Collapsed").click();
    await settle(app);
    expect(loadNavigationPreferences()).toEqual({ pinnedIds: ["chat"], mobileCollapsed: true });
    expect(dialog.preferencesSaveFailed).toBe(false);
  });

  it("persists order changes across the dialog, mobile tabs, and desktop tools without changing selection", async () => {
    saveNavigationPreferences({ pinnedIds: [], orderedIds: ["missing:tool"], mobileCollapsed: false });
    const app = new RenderOnlyApp();
    const registry: unknown = Reflect.get(app, "plugins");
    const shell: unknown = Reflect.get(app, "appShell");
    if (!(registry instanceof PluginRegistry) || !(shell instanceof AppShellController)) throw new Error("Expected app controllers");
    Reflect.set(app, "verifiedPluginModeByMachine", new Map([["local", "recovery-disabled"]]));
    await registry.register({
      id: "render-test",
      plugin: { apiVersion: 4, name: "Render test", activate: () => ({ contributions: {
        workspacePanels: [
          { id: "panel", title: "First", order: 1, render: () => html`<p>Selected content</p>` },
          { id: "second", title: "Second", order: 2, render: () => html`<p>Other content</p>` },
        ],
      } }) },
    });
    patchState(app, { selectedWorkspace: workspace, workspaces: [workspace], mainView: "workspace", workspaceTool: "render-test:panel" });
    shell.isMobileNavigationLayout = true;
    shell.isDesktopSideBySideLayout = false;
    document.body.append(app);
    await settle(app);
    namedButton(app.shadowRoot?.querySelector("app-mobile-main-tabs")?.shadowRoot, "Navigation").click();
    await settle(app);
    const dialog = app.shadowRoot?.querySelector<NavigationDialog>("navigation-dialog");
    if (dialog == null) throw new Error("Expected navigation dialog");
    const sharedTitles = () => [...app.shadowRoot?.querySelector("app-mobile-main-tabs")?.shadowRoot?.querySelectorAll<HTMLButtonElement>(".mobile-tabs button") ?? []].map((button) => button.title);
    const toolTitles = () => [...app.shadowRoot?.querySelector("workspace-panel")?.shadowRoot?.querySelectorAll<HTMLButtonElement>(".tabs button") ?? []].map((button) => button.title);
    const destinations = () => dialog.tabs.map((tab) => tab.id);
    const universe = ["navigation", "chat", "render-test:panel", "render-test:second"];
    expect(dialog.pinUniverse).toEqual(universe);
    expect(destinations()).toEqual(universe);

    // Drive the dialog's public preference boundary; reorder gestures have their own UI tests.
    const move = async (id: string, neighbor: string, position: "before" | "after") => {
      dialog.onPreferencesChange?.({ ...dialog.preferences, orderedIds: moveNavigationTab(id, neighbor, position, dialog.preferences.orderedIds, dialog.pinUniverse ?? []) }, "orderedIds");
      await settle(app);
      expect(app.shadowRoot?.querySelector("workspace-panel")?.shadowRoot?.querySelector(".panel-content")?.textContent).toContain("Selected content");
      expect(dialog.selectedTab).toBe("render-test:panel");
    };
    await move("render-test:second", "navigation", "before");
    expect(destinations()).toEqual(["render-test:second", "navigation", "chat", "render-test:panel"]);
    expect(sharedTitles()).toEqual(["Second", "Sessions", "Chat", "First", "Navigation"]);

    shell.isMobileNavigationLayout = false;
    shell.isDesktopSideBySideLayout = true;
    app.requestUpdate();
    await settle(app);
    expect(destinations()).toEqual(["render-test:second", "render-test:panel"]);
    expect(toolTitles()).toEqual(["Second", "First"]);
    expect(dialog.pinUniverse).toEqual(universe);
    await move("render-test:panel", "render-test:second", "before");
    expect(destinations()).toEqual(["render-test:panel", "render-test:second"]);
    expect(toolTitles()).toEqual(["First", "Second"]);
    expect(loadNavigationPreferences().orderedIds).toEqual(["missing:tool", "render-test:panel", "render-test:second", "navigation", "chat"]);

    // Pin filtering must not undo ordering, including when the shared strip returns.
    dialog.onPreferencesChange?.({ ...dialog.preferences, pinnedIds: ["chat", "render-test:second"] }, "pinnedIds");
    await settle(app);
    expect(toolTitles()).toEqual(["Second"]);
    for (const mobile of [false, true]) {
      shell.isDesktopSideBySideLayout = false;
      shell.isMobileNavigationLayout = mobile;
      app.requestUpdate();
      await settle(app);
      expect(sharedTitles()).toEqual(["Second", "Chat", "Navigation"]);
      expect(destinations()).toEqual(["render-test:panel", "render-test:second", ...(mobile ? ["navigation"] : []), "chat"]);
    }
    dialog.onPreferencesChange?.({ ...dialog.preferences, pinnedIds: [] }, "pinnedIds");
    await settle(app);
    document.body.replaceChildren();
    const reloaded = await mountApp({ selectedWorkspace: workspace }, () => html`<p>Restored tool</p>`);
    const restoredShell: unknown = Reflect.get(reloaded, "appShell");
    if (!(restoredShell instanceof AppShellController)) throw new Error("Expected shell controller");
    restoredShell.isMobileNavigationLayout = true;
    restoredShell.isDesktopSideBySideLayout = false;
    reloaded.requestUpdate();
    await settle(reloaded);
    expect([...reloaded.shadowRoot?.querySelector("app-mobile-main-tabs")?.shadowRoot?.querySelectorAll<HTMLButtonElement>(".mobile-tabs button") ?? []].map((button) => button.title)).toEqual(["Test", "Sessions", "Chat", "Navigation"]);
    namedButton(reloaded.shadowRoot?.querySelector("app-mobile-main-tabs")?.shadowRoot, "Navigation").click();
    await settle(reloaded);
    const restoredDialog = reloaded.shadowRoot?.querySelector<NavigationDialog>("navigation-dialog");
    expect(restoredDialog?.preferences).toEqual(loadNavigationPreferences());
    namedButton(restoredDialog?.shadowRoot, "Reset order").click();
    await settle(reloaded);
    expect(loadNavigationPreferences()).not.toHaveProperty("orderedIds");
    expect([...reloaded.shadowRoot?.querySelector("app-mobile-main-tabs")?.shadowRoot?.querySelectorAll<HTMLButtonElement>(".mobile-tabs button") ?? []].map((button) => button.title)).toEqual(["Sessions", "Chat", "Test", "Navigation"]);
    expect(restoredDialog?.tabs.map((tab) => tab.id)).toEqual(["navigation", "chat", "render-test:panel"]);
  });

  it("collapses only the mobile tab bar, keeping breadcrumbs and separate Navigation and Actions controls", async () => {
    saveNavigationPreferences({ pinnedIds: [], mobileCollapsed: true });
    const { app } = await mountMobileNavigationApp({
      selectedProject: { id: "project", name: "Project", path: "/repo", createdAt: "now" },
      selectedWorkspace: workspace, selectedSession: session, mainView: "navigation",
    });
    expect(app.shadowRoot?.querySelector("app-mobile-main-tabs")).toBeNull();
    const context = app.shadowRoot?.querySelector("app-context-bar");
    expect(context?.shadowRoot?.querySelector('nav[aria-label="Current location"]')).not.toBeNull();
    for (const [kind, label] of [["Project", "Project"], ["Workspace", "main"], ["Session", "Current chat"]] as const) {
      expect(context?.shadowRoot?.querySelector(`button[aria-label^="${kind}:"]`)?.textContent).toContain(label);
    }
    const navigation = namedButton(context?.shadowRoot, "Navigation");
    const actions = namedButton(context?.shadowRoot, "Show Actions");
    expect(navigation).not.toBe(actions);
    expect(navigation.classList.contains("selected")).toBe(true);
    navigation.click();
    await settle(app);
    const dialog = app.shadowRoot?.querySelector("navigation-dialog");
    expect(dialog).toBeInstanceOf(NavigationDialog);
    namedButton(dialog?.shadowRoot, "Expanded").click();
    await settle(app);
    const tabStrip = app.shadowRoot?.querySelector("app-mobile-main-tabs");
    expect(tabStrip).not.toBeNull();
    expect(context?.shadowRoot?.querySelector('button[aria-label="Navigation"]')).toBeNull();
    expect(namedButton(tabStrip?.shadowRoot, "Navigation").classList.contains("selected")).toBe(false);
    expect(loadNavigationPreferences()).toEqual({ pinnedIds: [], mobileCollapsed: false });
  });

  it("restores focus to the replacement Navigation control after expanding mobile tabs", async () => {
    saveNavigationPreferences({ pinnedIds: [], mobileCollapsed: true });
    const { app } = await mountMobileNavigationApp();
    const navigation = namedButton(app.shadowRoot?.querySelector("app-context-bar")?.shadowRoot, "Navigation");
    navigation.focus();
    navigation.click();
    await settle(app);
    const dialog = app.shadowRoot?.querySelector("navigation-dialog");
    namedButton(dialog?.shadowRoot, "Expanded").click();
    await settle(app);
    const replacement = namedButton(app.shadowRoot?.querySelector("app-mobile-main-tabs")?.shadowRoot, "Navigation");
    expect(navigation.isConnected).toBe(false);
    namedButton(dialog?.shadowRoot, "Close").click();
    await settle(app);
    expect(app.shadowRoot?.querySelector("navigation-dialog")).toBeNull();
    expect(deepActiveElement(document)).toBe(replacement);
    replacement.click();
    await settle(app);
    expect(app.shadowRoot?.querySelector("navigation-dialog")).toBeInstanceOf(NavigationDialog);
  });

  it("restores tabs outside the mobile layout without losing the mobile collapse preference", async () => {
    saveNavigationPreferences({ pinnedIds: [], mobileCollapsed: false });
    const { app, shell } = await mountMobileNavigationApp();
    namedButton(app.shadowRoot?.querySelector("app-mobile-main-tabs")?.shadowRoot, "Navigation").click();
    await settle(app);
    namedButton(app.shadowRoot?.querySelector("navigation-dialog")?.shadowRoot, "Collapsed").click();
    await settle(app);
    expect(app.shadowRoot?.querySelector("app-mobile-main-tabs")).toBeNull();
    expect(loadNavigationPreferences().mobileCollapsed).toBe(true);

    shell.isMobileNavigationLayout = false;
    app.requestUpdate();
    await settle(app);
    expect(app.shadowRoot?.querySelector("app-mobile-main-tabs")).not.toBeNull();
    expect(loadNavigationPreferences().mobileCollapsed).toBe(true);

    shell.isMobileNavigationLayout = true;
    app.requestUpdate();
    await settle(app);
    expect(app.shadowRoot?.querySelector("app-mobile-main-tabs")).toBeNull();
  });

  it("composes transcript, composer, and status under one conversation boundary", async () => {
    const status = { ...sessionStatus(session.id), isStreaming: true };
    const app = await mountApp({ selectedSession: session, status });
    await settle(app);
    const layout = app.shadowRoot?.querySelector<ConversationLayout>("conversation-layout");
    expect(layout).toBeInstanceOf(ConversationLayout);
    expect(layout?.status).toEqual(status);
    expect(layout?.querySelector("chat-view")).toBeInstanceOf(ChatView);
    expect(layout?.querySelector('[slot="composer"] prompt-editor')).toBe(promptEditor(app));
    expect(layout?.querySelector('[slot="status"]')).toBeInstanceOf(StatusBar);
    await layout?.updateComplete;
    expect(layout?.shadowRoot?.querySelector(".activity-text")?.textContent).toBe("running");
  });

  it("updates the cross-instance alert, accessible name and dismissal control live in both pseudo modes", async () => {
    const app = await mountApp({ selectedSession: session, status: { ...sessionStatus(session.id), recentlyActiveElsewhere: true } });
    await settle(app);
    const editor = promptEditor(app);
    const notice = app.shadowRoot?.querySelector(".composer-activity-notice");
    if (notice == null) throw new Error("Missing activity alert");
    const button = notice.querySelector("button");
    if (button == null) throw new Error("Missing acknowledgement button");
    for (const language of ["en-XA", "ar-XB"]) {
      await localization.setPreferences({ language, formatLocale: "en" });
      await settle(app);
      expect(notice.getAttribute("aria-label")).toBe(appFeedbackMessages.t("activityLabel"));
      expect(notice.querySelector("p")?.textContent).toBe(appFeedbackMessages.t("activityNotice"));
      expect(button.textContent).toBe(appFeedbackMessages.t("dismissActivity"));
      expect(button.textContent).not.toBe("Dismiss and continue");
      expect(editor.disabled).toBe(true);
    }
    button.click();
    await settle(app);
    expect(app.shadowRoot?.querySelector(".composer-activity-notice")).toBeNull();
    expect(editor.disabled).toBe(false);
  });

  it("updates deferred conversation-loading guidance live without mounting the transcript", async () => {
    manualAnimationFrames();
    const app = new RenderOnlyApp();
    const controller: unknown = Reflect.get(app, "sessions");
    if (!(controller instanceof SessionController)) throw new Error("Missing sessions");
    vi.spyOn(controller, "isChatLoadDeferred", "get").mockReturnValue(true);
    patchState(app, { selectedWorkspace: workspace, selectedSession: session, mainView: "chat" });
    document.body.append(app);
    await settle(app);
    for (const language of ["en-XA", "ar-XB"]) {
      await localization.setPreferences({ language, formatLocale: "en" });
      await settle(app);
      expect(app.shadowRoot?.querySelector('[role="status"]')?.textContent).toBe(appFeedbackMessages.t("loadingConversation"));
      expect(app.shadowRoot?.querySelector('[role="status"]')?.textContent).not.toBe("Loading conversation…");
      expect(app.shadowRoot?.querySelector("chat-view")).toBeNull();
    }
  });

  it("updates Notices availability without changing routes or pins and scopes dismiss requests to the current session", async () => {
    saveNavigationPreferences({ pinnedIds: ["chat", "core:notices"], mobileCollapsed: false });
    const dismiss = vi.spyOn(SessionController.prototype, "dismissWarning").mockResolvedValue(undefined);
    const snapshot = sessionStatus(session.id, [{ severity: "warning", message: "Persistent condition", dismiss: { id: "billing" } }]);
    const { app } = await mountMobileNavigationApp({ selectedSession: session, selectedWorkspace: workspace, status: snapshot, mainView: "chat" });
    const tabs = app.shadowRoot?.querySelector<AppMobileMainTabs>("app-mobile-main-tabs");
    expect(tabs?.tabs.find((tab) => tab.id === "core:notices")?.badge).toBe(1);
    tabs?.onSelect?.("core:notices"); await settle(app);
    const panel = app.shadowRoot?.querySelector<WorkspacePanel>("workspace-panel");
    panel?.shadowRoot?.querySelector("session-notices-panel")?.shadowRoot?.querySelector<HTMLButtonElement>(".session-warning-dismiss")?.click();
    expect(dismiss).toHaveBeenCalledWith("billing");
    panel?.dispatchEvent(new CustomEvent("session-notice-dismiss", { detail: { machineId: "other", sessionId: session.id, dismissId: "billing" } }));
    expect(dismiss).toHaveBeenCalledOnce();
    const url = window.location.href;
    patchState(app, { status: sessionStatus(session.id) }); await settle(app);
    expect(tabs?.tabs.some((tab) => tab.id === "core:notices")).toBe(false);
    expect(panel?.shadowRoot?.querySelector("session-notices-panel")).toBeNull();
    expect(panel?.error).not.toBe("");
    expect(window.location.href).toBe(url);
    expect(loadNavigationPreferences().pinnedIds).toEqual(["chat", "core:notices"]);
    patchState(app, { status: snapshot }); await settle(app);
    expect(tabs?.tabs.some((tab) => tab.id === "core:notices")).toBe(true);
    expect(panel?.shadowRoot?.querySelector("session-notices-panel")?.status?.warnings).toEqual(snapshot.warnings);
  });

  it.each([false, true])("places Notices after Chat, or first when Chat has no tab (desktop=%s)", async (desktop) => {
    const app = new RenderOnlyApp();
    patchState(app, { selectedSession: session, selectedWorkspace: workspace, status: sessionStatus(session.id, [{ severity: "warning", message: "Persistent condition" }]), mainView: "chat" });
    const registry: unknown = Reflect.get(app, "plugins");
    if (!(registry instanceof PluginRegistry)) throw new Error("Expected plugin registry");
    Reflect.set(app, "verifiedPluginModeByMachine", new Map([["local", "recovery-disabled"]]));
    await registry.register({ id: "ordered-panel", plugin: { apiVersion: 5, name: "Ordered panel", activate: () => ({ contributions: {
      applicationPanels: [{ id: "files", title: "Files", order: 10, render: () => html`Files` }],
    } }) } });
    const shell: unknown = Reflect.get(app, "appShell");
    if (!(shell instanceof AppShellController)) throw new Error("Expected shell controller");
    shell.isDesktopSideBySideLayout = desktop;
    shell.isMobileNavigationLayout = !desktop;
    document.body.append(app); await settle(app);
    if (desktop) {
      const panel = app.shadowRoot?.querySelector<WorkspacePanel>("workspace-panel");
      expect(panel?.panels.map(({ id }) => id)).toEqual(["core:notices", "ordered-panel:files"]);
    } else {
      const tabs = app.shadowRoot?.querySelector<AppMobileMainTabs>("app-mobile-main-tabs");
      const ids = tabs?.tabs.map(({ id }) => id) ?? [];
      expect(ids.slice(ids.indexOf("chat"))).toEqual(["chat", "core:notices", "ordered-panel:files"]);
    }
  });

  it("keeps the activity notice in the blocked composer until dismissal without losing drafts or attachments", async () => {
    const send = vi.spyOn(SessionController.prototype, "send").mockResolvedValue(true);
    const key = machineSessionKey("local", session.id);
    saveDraft(key, "Unsent draft");
    saveStagedAttachments(key, [{ id: "file", kind: "file", name: "notes.txt", mimeType: "text/plain", data: "aGk=", size: 2 }]);
    const app = await mountApp({ selectedSession: session, status: sessionStatus(session.id) });
    await settle(app);
    const editor = promptEditor(app);
    expect(editor.disabled).toBe(false);

    patchState(app, { status: { ...sessionStatus(session.id, [{ severity: "warning", message: "Ordinary runtime warning" }]), recentlyActiveElsewhere: true } });
    await settle(app);
    const notice = app.shadowRoot?.querySelector(".composer-activity-notice");
    expect(notice?.getAttribute("role")).toBe("alert");
    expect(notice?.textContent).toContain("Recently active in another PI-WEB instance");
    expect(notice?.parentElement).toBe(editor.parentElement);
    expect(editor.parentElement?.classList.contains("composer-area")).toBe(true);
    expect(notice?.previousElementSibling).toBe(editor);
    expect(editor.hasAttribute("inert")).toBe(true);
    expect(editor.disabled).toBe(true);
    expect(editor.view?.contentDOM.getAttribute("contenteditable")).toBe("false");
    const sendButton = editor.shadowRoot?.querySelector<HTMLButtonElement>(".send-button");
    expect(sendButton?.disabled).toBe(true);
    sendButton?.click();
    editor.view?.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true, composed: true }));
    expect(send).not.toHaveBeenCalled();

    const chat = app.shadowRoot?.querySelector("chat-view");
    expect(chat?.hasAttribute("inert")).toBe(false);
    expect(chat?.shadowRoot?.textContent).not.toContain("Recently active in another PI-WEB instance");
    expect(chat?.shadowRoot?.textContent).not.toContain("Ordinary runtime warning");
    expect(app.shadowRoot?.querySelector(".composer-activity-notice")).toBe(notice);
    expect(editor.disabled).toBe(true);

    dismissActivityNotice(app);
    await settle(app);
    expect(app.shadowRoot?.querySelector(".composer-activity-notice")).toBeNull();
    expect(promptEditor(app)).toBe(editor);
    expect(editor.hasAttribute("inert")).toBe(false);
    expect(editor.disabled).toBe(false);
    expect(editor.view?.contentDOM.getAttribute("contenteditable")).toBe("true");
    expect(editor.view?.state.doc.toString()).toBe("Unsent draft");
    expect(editor.shadowRoot?.querySelector(".attachments")?.textContent).toContain("notes.txt");
    expect(deepActiveElement(document)).toBe(editor.view?.contentDOM);
    sendButton?.click();
    expect(send).toHaveBeenCalledOnce();
  });

  it("scopes activity acknowledgement by machine/session and asks again after activity elsewhere clears", async () => {
    const status = { ...sessionStatus(session.id), recentlyActiveElsewhere: true };
    const app = await mountApp({ selectedSession: session, status });
    await settle(app);
    dismissActivityNotice(app);
    await settle(app);
    expect(promptEditor(app).disabled).toBe(false);
    // Missing activity information, a stale session status, or unrelated warnings must not erase acknowledgement.
    patchState(app, { status: undefined });
    await settle(app);
    const missingActivityStatus: SessionStatus = { ...status };
    delete missingActivityStatus.recentlyActiveElsewhere;
    patchState(app, { status: missingActivityStatus });
    await settle(app);
    patchState(app, { status: sessionStatus("unrelated-session") });
    await settle(app);
    patchState(app, { status: { ...status, warnings: [{ severity: "warning", message: "New runtime warning" }] } });
    await settle(app);
    expect(promptEditor(app).disabled).toBe(false);

    const otherSession = { ...session, id: "other-session" };
    patchState(app, { selectedSession: otherSession, status: { ...status, sessionId: otherSession.id } });
    await settle(app);
    expect(promptEditor(app).disabled).toBe(true);
    patchState(app, { selectedSession: session, status });
    await settle(app);
    expect(promptEditor(app).disabled).toBe(false);

    patchState(app, { selectedMachine: { id: "remote", name: "Remote", kind: "remote", baseUrl: "https://remote.test", createdAt: "now", updatedAt: "now" } });
    await settle(app);
    expect(promptEditor(app).disabled).toBe(true);
    dismissActivityNotice(app);
    await settle(app);
    expect(promptEditor(app).disabled).toBe(false);
    patchState(app, { selectedMachine: undefined });
    await settle(app);
    expect(promptEditor(app).disabled).toBe(false);

    patchState(app, { status: sessionStatus(session.id) });
    await settle(app);
    patchState(app, { status });
    await settle(app);
    expect(promptEditor(app).disabled).toBe(true);
    expect(app.shadowRoot?.querySelector(".composer-activity-notice")).not.toBeNull();
  });

  it("re-arms the notice when activity clears and resumes while another session is selected", async () => {
    const status = { ...sessionStatus(session.id), recentlyActiveElsewhere: true };
    const app = await mountApp({ selectedSession: session, status, sessionStatuses: { [session.id]: status } });
    await settle(app);
    dismissActivityNotice(app);
    await settle(app);

    const otherSession = { ...session, id: "other-session" };
    patchState(app, { selectedSession: otherSession, status: sessionStatus(otherSession.id) });
    await settle(app);
    patchState(app, { sessionStatuses: { [session.id]: sessionStatus(session.id) } });
    await settle(app);
    patchState(app, { sessionStatuses: { [session.id]: status } });
    await settle(app);
    expect(promptEditor(app).disabled).toBe(false);
    expect(app.shadowRoot?.querySelector(".composer-activity-notice")).toBeNull();

    patchState(app, { selectedSession: session, status });
    await settle(app);
    expect(promptEditor(app).disabled).toBe(true);
    expect(app.shadowRoot?.querySelector(".composer-activity-notice")).not.toBeNull();
  });

  it("does not re-enable archived sessions when the activity notice is dismissed", async () => {
    const app = await mountApp({ selectedSession: { ...session, archived: true }, status: { ...sessionStatus(session.id), recentlyActiveElsewhere: true } });
    await settle(app);
    dismissActivityNotice(app);
    await settle(app);
    expect(app.shadowRoot?.querySelector(".composer-activity-notice")).toBeNull();
    expect(promptEditor(app).disabled).toBe(true);
  });

  it("does not update the selected chat for unrelated shell state, but does update its transcript", async () => {
    const app = await mountApp({ selectedSession: session, sessions: [session], messages: [{ role: "user", parts: [{ type: "text", text: "hello" }] }] });
    await settle(app);
    const chat = app.shadowRoot?.querySelector("chat-view");
    if (!(chat instanceof ChatView)) throw new Error("Expected selected chat");
    const render = vi.spyOn(chat, "render");

    patchState(app, { error: "Unrelated shell notice" });
    await settle(app);
    expect(render).not.toHaveBeenCalled();

    patchState(app, { messages: [{ role: "user", parts: [{ type: "text", text: "new transcript" }] }] });
    await settle(app);
    expect(render).toHaveBeenCalledOnce();
    expect(chat.messages[0]?.parts[0]).toEqual({ type: "text", text: "new transcript" });
  });

  it.each(["before", "after"] as const)("updates diagram controls when plugins load %s the transcript without remounting or auto-preview", async (order) => {
    const diagramSession = { ...session, id: `diagram-${order}` };
    const app = await mountApp({ selectedWorkspace: workspace, workspaces: [workspace], mainView: "chat" });
    const messages: AppState["messages"] = [{ role: "assistant", parts: [{ type: "text", text: "```mermaid\ngraph TD; A-->B\n```" }] }];
    if (order === "after") patchState(app, { selectedSession: diagramSession, sessions: [diagramSession], messages });
    await settle(app);
    const initialFormatted = app.shadowRoot?.querySelector("chat-view")?.shadowRoot?.querySelector("formatted-text");
    if (order === "after") {
      expect(initialFormatted).toBeInstanceOf(FormattedText);
      expect(initialFormatted?.shadowRoot?.querySelector(".formatted")?.textContent).toContain("graph TD");
      expect(initialFormatted?.shadowRoot?.querySelector("pi-web-content-renderer")).toBeNull();
    }

    const draw = vi.fn((input: ContentRendererInput) => { void input; return html`<b>Rendered diagram</b>`; });
    const result: ExternalPluginLoadResult = {
      terminalMode: "recovery-disabled", declarations: [{ id: "mermaid" }], failures: [],
      registrations: [{ id: "mermaid", plugin: {
        apiVersion: 5, name: "Mermaid", activate: () => ({ contributions: { contentRenderers: [{
          id: "diagram", title: "Diagram", languages: ["mermaid"], render: draw,
        }] } }),
      } }],
    };
    const register: unknown = Reflect.get(app, "registerExternalPlugins");
    if (typeof register !== "function") throw new Error("Expected plugin registration boundary");
    expect(await register.call(app, "Test plugins", () => Promise.resolve(result))).toBe(true);
    if (order === "before") patchState(app, { selectedSession: diagramSession, sessions: [diagramSession], messages });
    await settle(app);

    const formatted = app.shadowRoot?.querySelector("chat-view")?.shadowRoot?.querySelector("formatted-text");
    if (!(formatted instanceof FormattedText)) throw new Error("Expected formatted chat text");
    await settleDeferredContent(formatted);
    if (order === "after") expect(formatted).toBe(initialFormatted);
    const host = formatted.shadowRoot?.querySelector("pi-web-content-renderer");
    if (!(host instanceof ContentRendererHost)) throw new Error("Expected diagram controls");
    const renderButton = [...host.shadowRoot?.querySelectorAll("button") ?? []].find((button) => button.textContent.trim() === "Diagram");
    expect(renderButton).toBeDefined();
    expect(draw).not.toHaveBeenCalled();
    renderButton?.click();
    await settle(app);
    await settleDeferredContent(host);
    expect(host.shadowRoot?.querySelector("b")?.textContent).toBe("Rendered diagram");
    expect(draw).toHaveBeenCalledOnce();
    const input = draw.mock.calls[0]?.[0];
    expect(input?.signal.aborted).toBe(false);
    const markdownRender = vi.spyOn(formatted, "render");

    const registry: unknown = Reflect.get(app, "plugins");
    if (!(registry instanceof PluginRegistry)) throw new Error("Expected plugin registry");
    await registry.register({ id: "unrelated", plugin: { apiVersion: 4, name: "Unrelated", activate: () => ({ contributions: {} }) } });
    patchState(app, { error: "Unrelated shell update" });
    await settle(app);
    expect(markdownRender).not.toHaveBeenCalled();
    expect(formatted.shadowRoot?.querySelector("pi-web-content-renderer")).toBe(host);
    expect(draw).toHaveBeenCalledOnce();
    expect(input?.signal.aborted).toBe(false);
  });

  it("refreshes guarded surfaces when built-in registration finishes asynchronously", async () => {
    let finishActivation: () => void = () => { throw new Error("Activation gate was not initialized"); };
    const ready = new Promise<void>((resolve) => { finishActivation = resolve; });
    vi.spyOn(core, "createCorePlugin").mockReturnValueOnce({
      ...core.corePlugin,
      activate: async () => {
        await ready;
        return { contributions: { workspacePanels: [{
          id: "late-panel", title: "Late panel", render: () => html`<p>Loaded asynchronously</p>`,
        }] } };
      },
    });
    const app = new RenderOnlyApp();
    patchState(app, { selectedWorkspace: workspace, workspaces: [workspace] });
    Reflect.set(app, "verifiedPluginModeByMachine", new Map([["local", "recovery-disabled"]]));
    document.body.append(app);
    await settle(app);
    expect(app.shadowRoot?.querySelector("workspace-panel")?.shadowRoot?.textContent).not.toContain("Loaded asynchronously");

    finishActivation();
    const registration: unknown = Reflect.get(app, "builtInPluginsReady");
    if (!(registration instanceof Promise)) throw new Error("Expected built-in registration");
    await registration;
    await settle(app);
    expect(app.shadowRoot?.querySelector("workspace-panel")?.shadowRoot?.textContent).toContain("Loaded asynchronously");
  });

  it("keeps sidebar rows, focus, and workspace tools outside transcript-only updates", async () => {
    const panelRender = vi.fn(() => html`<p>Workspace tool</p>`);
    const app = await mountApp({ selectedWorkspace: workspace, workspaces: [workspace], selectedSession: session, sessions: [session] }, panelRender);
    await settle(app);
    const workspacePanel = app.shadowRoot?.querySelector("workspace-panel");
    if (!(workspacePanel instanceof WorkspacePanel)) throw new Error("Expected workspace panel");
    const workspaceRender = vi.spyOn(workspacePanel, "render");
    const sidebar = app.shadowRoot?.querySelector("pi-web-bundled-standard-sidebar");
    const row = sidebar?.shadowRoot?.querySelector<HTMLElement>("#navigation-sessions .ui-nav-row");
    if (!(sidebar instanceof LitElement) || !row) throw new Error("Expected bundled Standard Sidebar and its session row");
    row.focus();
    expect(deepActiveElement(document)).toBe(row);
    const sidebarUpdate = vi.spyOn(sidebar, "requestUpdate");
    panelRender.mockClear();

    patchState(app, { messages: [{ role: "assistant", parts: [{ type: "text", text: "streaming" }] }] });
    await settle(app);
    expect(workspaceRender).not.toHaveBeenCalled();
    expect(panelRender).not.toHaveBeenCalled();
    expect(sidebarUpdate).not.toHaveBeenCalled();
    expect(deepActiveElement(document)).toBe(row);
  });

  it("refreshes plugin surfaces on explicit invalidation and public context changes", async () => {
    let context: WorkspacePanelContext | undefined;
    let label = "Original";
    const panelRender = vi.fn((next: WorkspacePanelContext) => {
      context = next;
      return html`<p>${label}: ${next.state.selectedSession?.name ?? "no session"}</p>`;
    });
    const app = await mountApp({ selectedProject: { id: workspace.projectId, name: "Project", path: workspace.path, createdAt: "now" },
      selectedWorkspace: workspace, workspaces: [workspace] }, panelRender, () => label);
    await settle(app);
    panelRender.mockClear();

    label = "Refreshed";
    if (context === undefined) throw new Error("Expected plugin context");
    context.host.requestRender();
    await settle(app);
    expect(panelRender).toHaveBeenCalledOnce();
    expect(app.shadowRoot?.querySelector("workspace-panel")?.shadowRoot?.textContent).toContain("Refreshed: no session");
    expect(app.shadowRoot?.querySelector("app-mobile-main-tabs")?.shadowRoot?.querySelector(".tab-badge")?.textContent).toBe("Refreshed");
    expect(sidebarRoot(app)?.querySelector("#navigation-workspaces")?.textContent).toContain("Refreshed");

    panelRender.mockClear();
    patchState(app, { selectedSession: session, sessions: [session] });
    await settle(app);
    expect(panelRender).toHaveBeenCalledOnce();
    expect(app.shadowRoot?.querySelector("workspace-panel")?.shadowRoot?.textContent).toContain("Refreshed: Current chat");
  });

  it("refreshes query and upload capabilities without a workspace change", async () => {
    let context: WorkspacePanelContext | undefined;
    const app = await mountApp({ selectedWorkspace: workspace, workspaces: [workspace] }, (next) => {
      context = next;
      return html`<p>Tool</p>`;
    });
    await settle(app);
    if (context === undefined) throw new Error("Expected plugin context");
    const previousFiles = context.files;

    window.history.replaceState(null, "", "?project=project&workspace=workspace&render-test.panel--item=next");
    app.requestUpdate();
    await settle(app);
    expect(context.navigation?.query["item"]).toBe("next");

    Reflect.set(app, "workspaceUploadDefaultFolder", "new-uploads");
    await settle(app);
    expect(context.files).not.toBe(previousFiles);
    expect(context.files.capabilityVersion).toBe(1);
    if (context.files.capabilityVersion !== 1) throw new Error("Expected files capability");
    expect(context.files.defaultUploadFolder).toBe("new-uploads");
  });

  it("renews workspace navigation after reselecting the active Chat tab", async () => {
    window.history.replaceState(null, "", "?project=project&workspace=workspace&tool=render-test%3Apanel&view=chat");
    let context: WorkspacePanelContext | undefined;
    const app = await mountApp({
      selectedProject: { id: "project", name: "Project", path: "/repo", createdAt: "now" },
      selectedWorkspace: workspace, workspaces: [workspace],
      workspaceTool: "render-test:panel", mainView: "chat",
    }, (next) => {
      context = next;
      return html`<button aria-label="Open folder" @click=${() => next.navigation?.set("folder", "src")}>Open folder</button>`;
    });
    await settle(app);
    const previousContext = context;
    const url = window.location.href;
    const chat = app.shadowRoot?.querySelector("app-mobile-main-tabs")?.shadowRoot?.querySelector<HTMLButtonElement>('button[title="Chat"]');
    if (chat === undefined || chat === null) throw new Error("Expected Chat tab");
    chat.click();
    await settle(app);
    expect(window.location.href).toBe(url);
    expect(previousContext?.navigation?.set("folder", "stale")).toBe(false);

    const folder = app.shadowRoot?.querySelector("workspace-panel")?.shadowRoot?.querySelector('button[aria-label="Open folder"]');
    if (!(folder instanceof HTMLButtonElement)) throw new Error("Expected folder action");
    folder.click();
    await settle(app);
    expect(new URL(window.location.href).searchParams.get("render-test.panel--folder")).toBe("src");
  });

  it("opens chat file links through generic panel navigation and rejects stale workspace requests", async () => {
    const app = await mountApp({
      selectedProject: { id: "project", name: "Project", path: "/repo", createdAt: "now" },
      selectedWorkspace: workspace, workspaces: [workspace], selectedSession: session, sessions: [session],
      mainView: "chat", messages: [{ role: "assistant", parts: [{ type: "text", text: "file://./reports/a%20%231.txt" }] }],
    });
    const registry: unknown = Reflect.get(app, "plugins");
    if (!(registry instanceof PluginRegistry)) throw new Error("Expected plugin registry");
    Reflect.set(app, "verifiedPluginModeByMachine", new Map([["local", "recovery-disabled"]]));
    const fileOpenQuery = vi.fn((_context: WorkspacePanelContext, path: string) => ({ file: path }));
    await registry.register({ id: "viewer", plugin: {
      apiVersion: 4, name: "Viewer", activate: () => ({ contributions: { workspacePanels: [{
        id: "files", title: "Viewer", fileOpenQuery,
        render: (context) => html`<p>Selected: ${context.navigation?.query["file"]}</p>`,
      }] } }),
    } });
    await settle(app);
    const chat = app.shadowRoot?.querySelector("chat-view");
    const formatted = chat?.shadowRoot?.querySelector("formatted-text");
    if (!(formatted instanceof FormattedText)) throw new Error("Expected formatted chat text");
    await settleDeferredContent(formatted);
    const anchor = formatted.shadowRoot?.querySelector("a");
    if (!(anchor instanceof HTMLAnchorElement)) throw new Error("Expected file link");
    const detail = { machineId: "local", projectId: "project", workspaceId: "workspace", root: "/repo", path: "reports/a #1.txt" };
    for (const field of ["machineId", "projectId", "workspaceId", "root"] as const) {
      const stale = new CustomEvent("workspace-file-open", {
        detail: { ...detail, [field]: "stale" }, bubbles: true, composed: true, cancelable: true,
      });
      formatted.dispatchEvent(stale);
      expect(stale.defaultPrevented).toBe(false);
    }
    expect(fileOpenQuery).not.toHaveBeenCalled();

    const click = new MouseEvent("click", { bubbles: true, composed: true, cancelable: true });
    anchor.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    expect(fileOpenQuery).toHaveBeenCalledOnce();
    expect(anchor.href).toContain("download=1");
    await settle(app);
    const query = new URL(window.location.href).searchParams;
    expect(query.get("tool")).toBe("viewer:files");
    expect(query.get("viewer.files--file")).toBe("reports/a #1.txt");
    expect(app.shadowRoot?.querySelector("workspace-panel")?.shadowRoot?.textContent).toContain("Selected: reports/a #1.txt");

    await registry.dispose();
    const unhandled = new CustomEvent("workspace-file-open", { detail, bubbles: true, composed: true, cancelable: true });
    formatted.dispatchEvent(unhandled);
    expect(unhandled.defaultPrevented).toBe(false);
  });

  it.each(["session-refresh", "workspace-sessions-refresh"] as const)("offers Retry for a persistent %s failure without a reconnect banner", async (recovery: BrowserErrorRecovery) => {
    window.history.replaceState(null, "", `?${new URLSearchParams({ project: workspace.projectId, workspace: workspace.id, session: session.id })}`);
    const scope = recovery === "session-refresh"
      ? sessionBrowserErrorScope("local", session.id, { cwd: session.cwd, projectId: workspace.projectId, workspaceId: workspace.id })
      : workspaceBrowserErrorScope("local", workspace.projectId, workspace.id);
    const app = await mountApp({
      selectedProject: { id: workspace.projectId, name: "Project", path: workspace.path, createdAt: "now" },
      selectedWorkspace: workspace, selectedSession: session, mainView: "chat",
      browserErrors: reportBrowserError({}, scope, "Updates could not be refreshed. Check your connection and retry.", recovery),
    });
    const sessions: unknown = Reflect.get(app, "sessions");
    if (!(sessions instanceof SessionController)) throw new Error("Expected SessionController");
    const refreshSelected = vi.spyOn(sessions, "refreshSelectedSession").mockResolvedValue();
    const refreshWorkspace = vi.spyOn(sessions, "refreshCurrentWorkspaceSessions").mockResolvedValue();
    await settle(app);
    const retry = namedButton(app.shadowRoot?.querySelector("notification-area")?.shadowRoot, "Retry");
    retry.click();

    if (recovery === "session-refresh") {
      expect(refreshSelected).toHaveBeenCalledExactlyOnceWith(session.id, { recoverNetwork: true });
      expect(refreshWorkspace).not.toHaveBeenCalled();
    } else {
      expect(refreshWorkspace).toHaveBeenCalledExactlyOnceWith("local", { recoverNetwork: true });
      expect(refreshSelected).not.toHaveBeenCalled();
    }
    expect(app.shadowRoot?.textContent).not.toContain("Reconnecting");
  });

  it("does not offer automatic recovery for a failed user action", async () => {
    window.history.replaceState(null, "", `?${new URLSearchParams({ session: session.id })}`);
    const app = await mountApp({
      selectedWorkspace: workspace, selectedSession: session, mainView: "chat",
      browserErrors: reportBrowserError({}, sessionBrowserErrorScope("local", session.id), "Prompt delivery could not be confirmed"),
    });
    await settle(app);
    const notifications = app.shadowRoot?.querySelector("notification-area")?.shadowRoot;
    expect(notifications?.textContent).toContain("Prompt delivery could not be confirmed");
    expect(notifications?.querySelector(".notification-retry")).toBeNull();
  });

  it("updates the workspace empty state as project loading completes", async () => {
    const app = await mountApp({ isLoadingProjects: true });
    await settle(app);
    expect(app.shadowRoot?.querySelector("workspace-panel")?.shadowRoot?.textContent).toContain("Loading projects");
    patchState(app, { isLoadingProjects: false });
    await settle(app);
    expect(app.shadowRoot?.querySelector("workspace-panel")?.shadowRoot?.textContent).toContain("No projects yet");
  });
});

function sessionStatus(sessionId: string, warnings: SessionWarning[] = []): SessionStatus {
  return {
    sessionId, isStreaming: false, isCompacting: false, isBashRunning: false,
    recentlyActiveElsewhere: false,
    pendingMessageCount: 0, queuedMessages: [],
    tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }, cost: 0,
    warnings,
  };
}

function promptEditor(app: PiWebApp): PromptEditor {
  const editor = app.shadowRoot?.querySelector("prompt-editor");
  if (!(editor instanceof PromptEditor)) throw new Error("Expected prompt editor");
  return editor;
}

function dismissActivityNotice(app: PiWebApp): void {
  const button = app.shadowRoot?.querySelector<HTMLButtonElement>(".composer-activity-notice button");
  if (button == null) throw new Error("Expected activity notice dismissal");
  expect(button.textContent).toBe("Dismiss and continue");
  button.click();
}

it.each([false, true])("hides only folder workspace UI and retains its workspace context (mobile=%s)", async (mobile) => {
  const app = await mountApp({
    selectedProject: { id: "project", name: "Project", path: "/repo/subdir", createdAt: "now" },
    selectedWorkspace: { ...workspace, path: "/repo/subdir" }, workspaces: [workspace],
    workspaceResolution: { projectId: "project", status: "folder", diagnostics: [], workspaces: [workspace] },
    mainView: "navigation",
  }, (context) => html`<p>${context.state.selectedWorkspace?.path}</p>`);
  const shell: unknown = Reflect.get(app, "appShell");
  if (!(shell instanceof AppShellController)) throw new Error("Expected shell controller");
  shell.isMobileNavigationLayout = mobile;
  app.requestUpdate();
  await settle(app);
  expect(sidebarRoot(app)).toBeTruthy();
  expect(sidebarRoot(app)?.querySelector("#navigation-workspaces")).toBeNull();
  if (mobile) expect(app.shadowRoot?.querySelector("app-context-bar")?.shadowRoot?.querySelector('button[aria-label^="Workspace:"]')).toBeNull();
  expect(app.shadowRoot?.querySelector("workspace-panel")?.shadowRoot?.textContent).toContain("/repo/subdir");

  for (const status of ["provider", "degraded"] as const) {
    patchState(app, { workspaceResolution: { projectId: "project", status, diagnostics: [], workspaces: [workspace] } });
    await settle(app);
    expect(sidebarRoot(app)?.querySelector("#navigation-workspaces")).toBeTruthy();
    if (mobile) expect(app.shadowRoot?.querySelector("app-context-bar")?.shadowRoot?.querySelector('button[aria-label^="Workspace:"]')).not.toBeNull();
  }
});

it("applies the quiet-mode gateway setting to the rendered transcript", async () => {
  const app = await mountApp({ selectedWorkspace: workspace, workspaces: [workspace], selectedSession: session, sessions: [session], mainView: "chat" });
  await settle(app);
  const chat = (): ChatView | null | undefined => app.shadowRoot?.querySelector("chat-view");
  expect(chat()).toBeInstanceOf(ChatView);
  expect(chat()?.quietMode).toBe(false);

  vi.spyOn(configApi, "config").mockResolvedValue(configResponse({ quietMode: true }));
  const loadConfig: unknown = Reflect.get(app, "loadClientConfig");
  if (typeof loadConfig !== "function") throw new Error("Expected loadClientConfig");
  await Reflect.apply(loadConfig, app, []);
  await settle(app);
  expect(chat()?.quietMode).toBe(true);

  patchState(app, { selectedSession: { ...session, id: "another-session" } });
  await settle(app);
  expect(chat()?.quietMode).toBe(true);
});

function namedButton(root: ParentNode | null | undefined, name: string): HTMLButtonElement {
  const button = [...root?.querySelectorAll<HTMLButtonElement>("button") ?? []]
    .find((candidate) => (candidate.getAttribute("aria-label") ?? candidate.textContent.trim()) === name);
  if (button === undefined) throw new Error(`Expected button: ${name}`);
  return button;
}

function sidebarRoot(app: PiWebApp): ShadowRoot | null | undefined {
  return app.shadowRoot?.querySelector("pi-web-bundled-standard-sidebar")?.shadowRoot;
}

async function mountMobileNavigationApp(patch: Partial<AppState> = {}) {
  const app = new RenderOnlyApp();
  await registerStandardSidebar(app, ["local", "remote"]);
  patchState(app, patch);
  const shell: unknown = Reflect.get(app, "appShell");
  if (!(shell instanceof AppShellController)) throw new Error("Expected shell controller");
  shell.isDesktopSideBySideLayout = false;
  shell.isMobileNavigationLayout = true;
  document.body.append(app);
  await settle(app);
  return { app, shell };
}

async function mountApp(patch: Partial<AppState>, panelRender?: (context: WorkspacePanelContext) => ReturnType<typeof html>, label?: () => string): Promise<RenderOnlyApp> {
  const app = new RenderOnlyApp();
  await registerStandardSidebar(app, ["local", "remote"]);
  if (panelRender !== undefined) {
    const registry: unknown = Reflect.get(app, "plugins");
    if (!(registry instanceof PluginRegistry)) throw new Error("Expected plugin registry");
    await registry.register({
      id: "render-test",
      plugin: {
        apiVersion: 4, name: "Render test",
        activate: () => ({ contributions: {
          workspacePanels: [{ id: "panel", title: "Test", render: panelRender, ...(label === undefined ? {} : { badge: label }) }],
          ...(label === undefined ? {} : { workspaceLabels: [{ id: "label", items: () => [{ type: "text" as const, text: label() }] }] }),
        } }),
      },
    });
  }
  Reflect.set(app, "state", { ...initialAppState(), ...patch });
  document.body.append(app);
  return app;
}

it("uses proposed rows and only lets the mounted sidebar narrow automatic session selection", async () => {
  const alternate = { ...session, id: "alternate", name: "Alternate chat" };
  const app = await mountApp({ selectedWorkspace: workspace, sessions: [session, alternate], mainView: "navigation" });
  await settle(app);
  const visibility = vi.fn<NonNullable<SidebarPanelContributionV6["visibleSessionIds"]>>(() => ["unknown", alternate.id, session.id]);
  await registerSidebar(app, { id: "visibility", title: "Visibility", render: () => html`<p>Custom sidebar</p>`, visibleSessionIds: visibility });
  sidebarButton(app, "Visibility").click();
  await settle(app);

  const sessions: unknown = Reflect.get(app, "sessions");
  if (!(sessions instanceof SessionController)) throw new Error("Expected session controller");
  expect(sessions.preferredSession(workspace.path, [session, alternate], undefined)?.id).toBe(session.id);

  visibility.mockReturnValue([alternate.id]);
  const proposed = [{ ...session, archived: true }, alternate];
  expect(sessions.preferredSession(workspace.path, proposed, undefined)?.id).toBe(alternate.id);
  expect(visibility).toHaveBeenLastCalledWith(app.shadowRoot?.querySelector(".sidebar-panel-body"),
    expect.objectContaining({ sessions: [expect.objectContaining({ id: session.id, archived: true }), expect.objectContaining({ id: alternate.id })] }));

  visibility.mockReturnValue([]);
  expect(sessions.preferredSession(workspace.path, [session, alternate], undefined)).toBeUndefined();
  expect(sessions.preferredSession(workspace.path, [session, alternate], session.id)).toBe(session);
  visibility.mockImplementation(() => { throw new Error("sidebar unavailable"); });
  const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  expect(sessions.preferredSession(workspace.path, [session, alternate], undefined)).toBe(session);
  expect(warning).toHaveBeenCalledWith(expect.stringContaining("sidebar-test:visibility"), expect.any(Error));

  sidebarButton(app, "Standard").click();
  await settle(app);
  visibility.mockClear();
  expect(sessions.preferredSession(workspace.path, [session, alternate], undefined)).toBe(session);
  expect(visibility).not.toHaveBeenCalled();
});

function sidebarButton(app: PiWebApp, label: string): HTMLButtonElement {
  const button = app.shadowRoot?.querySelector(`.sidebar-panel-buttons button[aria-label="${label}"]`);
  if (!(button instanceof HTMLButtonElement)) throw new Error(`Expected sidebar panel button ${label}`);
  return button;
}

async function registerSidebar(app: PiWebApp, panel: SidebarPanelContributionV6, machineId?: string): Promise<void> {
  const registry: unknown = Reflect.get(app, "plugins");
  if (!(registry instanceof PluginRegistry)) throw new Error("Expected plugin registry");
  Reflect.set(app, "verifiedPluginModeByMachine", new Map([["local", "recovery-disabled"], ["remote", "recovery-disabled"]]));
  await registry.register({
    id: machineId === undefined ? "sidebar-test" : `sidebar-${machineId}`,
    ...(machineId === undefined ? {} : { machineId, machineSpecific: true }),
    plugin: { apiVersion: 6, name: panel.title, activate: () => ({ contributions: { sidebarPanels: [panel] } }) },
  });
  app.requestUpdate();
  await settle(app);
}

function manualAnimationFrames(): () => void {
  const frames = new Map<number, FrameRequestCallback>();
  let nextId = 0;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frames.set(++nextId, callback);
    return nextId;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => { frames.delete(id); });
  return () => {
    const pending = [...frames.values()];
    frames.clear();
    for (const callback of pending) callback(0);
  };
}

function patchState(app: PiWebApp, patch: Partial<AppState>): void {
  const state: unknown = Reflect.get(app, "state");
  if (typeof state !== "object" || state === null) throw new Error("Expected app state");
  Reflect.set(app, "state", { ...state, ...patch });
}

async function settle(element: LitElement): Promise<void> {
  await element.updateComplete;
  for (const child of element.shadowRoot?.querySelectorAll("*") ?? []) {
    if (child instanceof LitElement) await settle(child);
  }
  await element.updateComplete;
}

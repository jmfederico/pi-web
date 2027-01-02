import { describe, expect, it, vi } from "vitest";
import type { SessionInfo } from "../api";
import { unarchivedDescendantCounts } from "../sessionDescendants";
import { initialAppState } from "../appState";
import { ChatTranscriptStore } from "../chatTranscriptStore";
import { browserErrorScopeKey, sessionBrowserErrorScope } from "../browserErrors";
import type { NavigationFreshness } from "./types";
import { SessionController } from "./sessionController";
import { InMemorySessionSelectionMemory } from "./sessionSelection";
import { defaultApi, deferred, emptyPage, emptyTranscriptApi, FakeSocket, oldSession, sessionKey, sessionLookupId, status, workspace, type AppState, type MessagePage } from "./sessionController.testSupport";

describe("SessionController reload and selection", () => {
  it.each([
    { modified: "2026-05-17T00:00:00.000Z", order: ["archived", "recent", oldSession.id, "still-archived"] },
    { modified: "2026-05-15T12:00:00.000Z", order: ["recent", "archived", oldSession.id, "still-archived"] },
  ])("restores an unselected session into date order ($modified) without changing selection", async ({ modified, order }) => {
    const archivedSession = { ...oldSession, id: "archived", modified, archived: true, archivedAt: "later" };
    const recentSession = { ...oldSession, id: "recent", modified: "2026-05-16T00:00:00.000Z" };
    const stillArchived = { ...oldSession, id: "still-archived", modified: "2026-05-18T00:00:00.000Z", archived: true };
    let state: AppState = {
      ...initialAppState(),
      selectedWorkspace: workspace,
      selectedSession: oldSession,
      sessions: [recentSession, oldSession, stillArchived, archivedSession],
    };
    const controller = new SessionController(
      () => state,
      (patch) => { state = { ...state, ...patch }; },
      () => undefined,
      new InMemorySessionSelectionMemory(),
      { api: { ...defaultApi, restore: () => Promise.resolve({ restored: true }) }, socket: new FakeSocket() },
    );

    const restored = await controller.restoreSession(archivedSession);

    expect(restored).toEqual({ ...oldSession, id: archivedSession.id, modified });
    expect(state.sessions.map((session) => session.id)).toEqual(order);
    expect(state.sessions.find((session) => session.id === archivedSession.id)).toEqual(restored);
    expect(state.sessions.find((session) => session.id === stillArchived.id)).toBe(stillArchived);
    expect(state.selectedSession).toBe(oldSession);
  });

  it.each([false, true])("restores without waiting for descendant counts and reconciles them later (selected: %s)", async (selected) => {
    const parent = { ...oldSession, id: "parent", path: "/tmp/parent.jsonl", parentSessionPath: oldSession.path };
    const archived = { ...parent, archived: true };
    const child = { ...oldSession, id: "child", path: "/tmp/child.jsonl", parentSessionPath: parent.path };
    const deeper = { ...oldSession, id: "deeper", path: "/tmp/deeper.jsonl", parentSessionPath: "/tmp/omitted.jsonl" };
    const selection = selected ? archived : oldSession;
    let state: AppState = {
      ...initialAppState(), selectedWorkspace: workspace, selectedSession: selection, sessionArchivesDeferred: true,
      sessions: [oldSession, archived, { ...child, archiveTreeParentPath: oldSession.path }, { ...deeper, archiveTreeParentPath: oldSession.path }],
    };
    const listing = deferred<SessionInfo[]>();
    const sessions = vi.fn(() => listing.promise);
    const socket = new FakeSocket();
    const controller = new SessionController(() => state, (patch) => { state = { ...state, ...patch }; }, () => undefined, undefined, {
      api: { ...emptyTranscriptApi, sessions, restore: () => Promise.resolve({ restored: true }), thinkingLevels: () => Promise.resolve({ levels: [] }) },
      socket, deferArchivedSessions: () => true,
    });
    try {
      const restoring = controller.restoreSession(archived);
      await vi.waitFor(() => { expect(sessions).toHaveBeenCalledExactlyOnceWith(workspace.path, "local", { archived: false, includeSessionId: selection.id }); });
      expect(socket.connectedSessionIds).toEqual(selected ? [parent.id] : []);
      expect(await restoring).toEqual(parent);
      expect(unarchivedDescendantCounts(state.sessions).get(parent.id)).toBe(1);
      listing.resolve([oldSession, parent, child, { ...deeper, archiveTreeParentPath: parent.path }]);
      await vi.waitFor(() => { expect(unarchivedDescendantCounts(state.sessions).get(parent.id)).toBe(2); });
      expect(unarchivedDescendantCounts(state.sessions).get(oldSession.id)).toBe(3);
      expect(state.selectedSession?.id).toBe(selection.id);
      expect(socket.connectedSessionIds).toEqual(selected ? [parent.id] : []);
    } finally {
      controller.dispose();
    }
  });

  it("reconciles a restored selected session after a view-only navigation change", async () => {
    const archivedSession = { ...oldSession, archived: true, archivedAt: "later" };
    const restoreRequest = deferred<{ restored: true }>();
    let state: AppState = {
      ...initialAppState(),
      selectedWorkspace: workspace,
      selectedSession: archivedSession,
      sessions: [archivedSession],
      mainView: "chat",
    };
    let currentView: string | undefined = "chat";
    let navigationCalls = 0;
    const navigation: NavigationFreshness = {
      generation: 1,
      scope: ["machine", "project", "workspace", "session"],
      isCurrent: () => true,
    };
    const api: typeof defaultApi = {
      ...defaultApi,
      restore: () => restoreRequest.promise,
      messages: () => Promise.resolve(emptyPage),
      status: () => Promise.resolve(status(archivedSession.id)),
      transcriptSnapshot: () => Promise.resolve({ page: emptyPage, status: status(archivedSession.id), seq: 0, partial: null }),
      thinkingLevels: () => Promise.resolve({ levels: [] }),
    };
    const controller = new SessionController(
      () => state,
      (patch) => { state = { ...state, ...patch }; },
      () => undefined,
      new InMemorySessionSelectionMemory(),
      {
        api,
        socket: new FakeSocket(),
        beginNavigationOperation: () => navigation,
        navigateToSession: () => {
          navigationCalls += 1;
          return Promise.resolve(false);
        },
        captureNavigation: () => ({
          machineId: "local",
          projectId: workspace.projectId,
          workspaceId: workspace.id,
          sessionId: archivedSession.id,
          view: currentView,
        }),
      },
    );

    const restoring = controller.restoreSession(archivedSession);
    currentView = "workspace";
    state = { ...state, mainView: "workspace" };
    restoreRequest.resolve({ restored: true });
    await restoring;

    expect(state.selectedSession?.archived).toBeUndefined();
    expect(state.sessions[0]?.archived).toBeUndefined();
    expect(state.mainView).toBe("workspace");
    expect(state.error).toBe("");
    expect(navigationCalls).toBe(0);
  });

  it("does not apply a restore completion after the selected route changes", async () => {
    const archivedSession = { ...oldSession, archived: true, archivedAt: "later" };
    const nextSession = { ...oldSession, id: "next-session", path: "/tmp/next-session.jsonl" };
    const restoreRequest = deferred<{ restored: true }>();
    let navigationCurrent = true;
    let state: AppState = {
      ...initialAppState(),
      selectedWorkspace: workspace,
      selectedSession: archivedSession,
      sessions: [archivedSession],
    };
    const navigation: NavigationFreshness = {
      generation: 1,
      scope: ["machine", "project", "workspace", "session"],
      isCurrent: () => navigationCurrent,
    };
    const controller = new SessionController(
      () => state,
      (patch) => { state = { ...state, ...patch }; },
      () => undefined,
      new InMemorySessionSelectionMemory(),
      {
        api: { ...defaultApi, restore: () => restoreRequest.promise },
        socket: new FakeSocket(),
        beginNavigationOperation: () => navigation,
      },
    );

    const restoring = controller.restoreSession(archivedSession);
    state = { ...state, selectedSession: nextSession, sessions: [nextSession] };
    navigationCurrent = false;
    restoreRequest.resolve({ restored: true });
    expect(await restoring).toBeUndefined();

    expect(state.selectedSession?.id).toBe(nextSession.id);
    expect(state.sessions).toEqual([nextSession]);
    expect(state.error).toBe("");
  });

  it("retains a stale restore failure under its originating session scope", async () => {
    const archivedSession = { ...oldSession, archived: true, archivedAt: "later" };
    const nextSession = { ...oldSession, id: "next-session", path: "/tmp/next-session.jsonl" };
    const restoreRequest = deferred<{ restored: true }>();
    let navigationCurrent = true;
    let state: AppState = {
      ...initialAppState(),
      selectedWorkspace: workspace,
      selectedSession: archivedSession,
      sessions: [archivedSession],
    };
    const navigation: NavigationFreshness = {
      generation: 1,
      scope: ["machine", "project", "workspace", "session"],
      isCurrent: () => navigationCurrent,
    };
    const controller = new SessionController(
      () => state,
      (patch) => { state = { ...state, ...patch }; },
      () => undefined,
      new InMemorySessionSelectionMemory(),
      {
        api: { ...defaultApi, restore: () => restoreRequest.promise },
        socket: new FakeSocket(),
        beginNavigationOperation: () => navigation,
      },
    );

    const restoring = controller.restoreSession(archivedSession);
    state = { ...state, selectedSession: nextSession, sessions: [nextSession] };
    navigationCurrent = false;
    restoreRequest.reject(new Error("origin restore unavailable"));
    expect(await restoring).toBeUndefined();

    const scope = sessionBrowserErrorScope("local", archivedSession.id, {
      cwd: archivedSession.cwd,
      projectId: workspace.projectId,
      workspaceId: workspace.id,
    });
    expect(state.browserErrors[browserErrorScopeKey(scope)]?.message).toBe("Error: origin restore unavailable");
    expect(state.selectedSession).toBe(nextSession);
    expect(state.sessions).toEqual([nextSession]);
  });

  it("reloads the selected session from disk, discards the cached transcript, and re-fetches history", async () => {
    const persistedSession = { ...oldSession, persisted: true };
    const cacheKey = sessionKey(oldSession.id);
    const freshPage: MessagePage = { messages: [{ role: "assistant", content: "fresh from disk" }], start: 1, total: 2 };
    const cachedPages = new Map<string, MessagePage>([[cacheKey, { messages: [{ role: "user", content: "stale cached transcript" }], start: 0, total: 2 }]]);
    const reloadCalls: string[] = [];
    const snapshotCalls: string[] = [];
    let state: AppState = {
      ...initialAppState(),
      selectedWorkspace: workspace,
      selectedSession: persistedSession,
      sessions: [persistedSession],
    };
    const api: typeof defaultApi = {
      ...defaultApi,
      reloadSession: (session) => {
        reloadCalls.push(sessionLookupId(session));
        return Promise.resolve({ reloaded: true });
      },
      transcriptSnapshot: (session) => {
        snapshotCalls.push(sessionLookupId(session));
        return Promise.resolve({ page: freshPage, status: status(sessionLookupId(session)), seq: 0, partial: null });
      },
      thinkingLevels: () => Promise.resolve({ levels: [] }),
    };
    const controller = new SessionController(
      () => state,
      (patch) => { state = { ...state, ...patch }; },
      () => undefined,
      new InMemorySessionSelectionMemory(),
      {
        api,
        socket: new FakeSocket(),
        transcripts: new ChatTranscriptStore({
          read: (sessionId) => cachedPages.get(sessionId),
          write: (sessionId, page) => { cachedPages.set(sessionId, page); },
          remove: (sessionId) => { cachedPages.delete(sessionId); },
        }),
      },
    );

    await controller.reloadSession(persistedSession);

    expect(reloadCalls).toEqual([oldSession.id]);
    expect(snapshotCalls).toEqual([oldSession.id]);
    expect(cachedPages.get(cacheKey)).toEqual(freshPage);
    expect(state.messages).toEqual([{ role: "assistant", parts: [{ type: "text", text: "fresh from disk" }] }]);
    expect(state.messagePageStart).toBe(1);
    expect(state.error).toBe("");
  });

  it("does not reload sessions from disk without a persisted server signal", async () => {
    const reloadCalls: string[] = [];
    let state: AppState = {
      ...initialAppState(),
      selectedWorkspace: workspace,
      selectedSession: oldSession,
      sessions: [oldSession],
    };
    const api: typeof defaultApi = {
      ...defaultApi,
      reloadSession: (session) => {
        reloadCalls.push(sessionLookupId(session));
        return Promise.resolve({ reloaded: true });
      },
    };
    const controller = new SessionController(
      () => state,
      (patch) => { state = { ...state, ...patch }; },
      () => undefined,
      new InMemorySessionSelectionMemory(),
      { api, socket: new FakeSocket() },
    );

    await controller.reloadSession(oldSession);
    await controller.reloadSession({ ...oldSession, persisted: false });

    expect(reloadCalls).toEqual([]);
    expect(state.error).toBe("");
  });

  it("routes archived-section collapse through the navigation boundary", async () => {
    const archivedSession = { ...oldSession, archived: true, archivedAt: "later" };
    let state: AppState = { ...initialAppState(), selectedWorkspace: workspace, sessions: [archivedSession], selectedSession: archivedSession };
    const selectedAtNavigation: string[] = [];
    const controller = new SessionController(
      () => state,
      (patch) => { state = { ...state, ...patch }; },
      () => undefined,
      new InMemorySessionSelectionMemory(),
      {
        api: { ...defaultApi, messages: () => Promise.resolve(emptyPage) },
        socket: new FakeSocket(),
        navigateToSession: (session, options) => {
          selectedAtNavigation.push(`${state.selectedSession?.id ?? "none"}:${options?.expected?.sessionId ?? "none"}`);
          state = { ...state, selectedSession: session };
          return Promise.resolve(true);
        },
      },
    );

    await controller.clearSelectionAfterArchivedCollapse();

    expect(selectedAtNavigation).toEqual([`${archivedSession.id}:${archivedSession.id}`]);
    expect(state.selectedSession).toBeUndefined();
  });

  it("forgets archived selections when the archived section collapse clears selection", async () => {
    const archivedSession = { ...oldSession, archived: true, archivedAt: "later" };
    let state: AppState = { ...initialAppState(), selectedWorkspace: workspace, sessions: [archivedSession] };
    const urlUpdates: ({ replace?: boolean | undefined } | undefined)[] = [];
    const api: typeof defaultApi = {
      ...defaultApi,
      messages: () => Promise.resolve(emptyPage),
    };
    const controller = new SessionController(
      () => state,
      (patch) => { state = { ...state, ...patch }; },
      (options) => { urlUpdates.push(options); },
      new InMemorySessionSelectionMemory(),
      { api, socket: new FakeSocket() },
    );

    await controller.selectSession(archivedSession, { updateUrl: false });
    expect(controller.preferredSession(workspace.path, state.sessions, undefined)).toBe(archivedSession);

    await controller.clearSelectionAfterArchivedCollapse();

    expect(state.selectedSession).toBeUndefined();
    expect(controller.preferredSession(workspace.path, state.sessions, undefined)).toBeUndefined();
    expect(urlUpdates).toEqual([undefined]);
  });
});

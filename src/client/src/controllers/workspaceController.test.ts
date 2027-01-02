import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppState } from "../appState";
import { initialAppState } from "../appState";
import { localization } from "../localization/browser";
import type { Machine, Project, SessionInfo, Workspace, WorkspaceProviderResolution } from "../api";
import { browserErrorScopeKey, projectBrowserErrorScope, workspaceBrowserErrorScope } from "../browserErrors";
import type { SessionController } from "./sessionController";
import type { NavigationFreshness, NavigationScope } from "./types";
import { WorkspaceController, type WorkspaceControllerDependencies } from "./workspaceController";

function machine(id: string): Machine {
  return { id, name: id, kind: id === "local" ? "local" : "remote", createdAt: "now", updatedAt: "now" };
}

function project(id: string, path: string): Project {
  return { id, name: id, path, createdAt: "now" };
}

function workspace(projectId: string, path: string, options: Partial<Workspace> = {}): Workspace {
  return {
    id: path,
    projectId,
    path,
    label: path,
    isMain: false,
    effectiveConfig: {},
    ...options,
  };
}

function session(cwd: string, id = "s1"): SessionInfo {
  return { id, cwd, path: `${cwd}/.sessions/${id}`, created: "now", modified: "now", messageCount: 1, firstMessage: "hello" };
}

function requireWorkspaceProvider(workspace: Workspace): NonNullable<Workspace["provider"]> {
  if (workspace.provider === undefined) throw new Error("Expected workspace provider");
  return workspace.provider;
}

type LoadWorkspaces = (
  projectId: string,
  machineId?: string,
  options?: { signal?: AbortSignal },
) => Promise<Workspace[]>;

type LoadSessions = (
  path: string,
  machineId?: string,
  options?: { signal?: AbortSignal },
) => Promise<SessionInfo[]>;

interface TestNavigationRoute {
  machine: string;
  project: string;
  workspace?: string;
  session?: string;
  tool?: string;
  view?: string;
}

interface Harness {
  controller: WorkspaceController;
  state: () => AppState;
  clearActiveSession: ReturnType<typeof vi.fn>;
  updateUrl: ReturnType<typeof vi.fn>;
  backgroundErrors: { message: string; error: unknown }[];
  setState: (patch: Partial<AppState>) => void;
}

function harness(
  initial: Partial<AppState>,
  loadWorkspaces: LoadWorkspaces,
  options: {
    topologyRefreshDebounceMs?: number;
    navigateToWorkspace?: WorkspaceControllerDependencies["navigateToWorkspace"];
    beginNavigationOperation?: WorkspaceControllerDependencies["beginNavigationOperation"];
    loadSessions?: LoadSessions;
    loadWorkspaceResolution?: NonNullable<WorkspaceControllerDependencies["api"]>["workspaceResolution"];
  } = {},
): Harness {
  let state: AppState = { ...initialAppState(), ...initial };
  const setState = (patch: Partial<AppState>) => { state = { ...state, ...patch }; };
  const clearActiveSession = vi.fn();
  const sessions: Pick<SessionController, "clearActiveSession" | "preferredSession" | "selectSession" | "sessionListScope"> = {
    clearActiveSession,
    sessionListScope: () => undefined,
    preferredSession: vi.fn(),
    selectSession: vi.fn(),
  };
  const updateUrl = vi.fn();
  const backgroundErrors: { message: string; error: unknown }[] = [];
  const controller = new WorkspaceController(
    () => state,
    setState,
    updateUrl,
    sessions,
    undefined,
    {
      api: {
        workspaces: loadWorkspaces,
        workspaceResolution: options.loadWorkspaceResolution ?? (async (projectId, machineId, options): Promise<WorkspaceProviderResolution> => ({
          projectId, status: "provider", ownerPluginId: "git", diagnostics: [], workspaces: await loadWorkspaces(projectId, machineId, options),
        })),
        sessions: options.loadSessions ?? vi.fn<(path: string, machineId?: string, options?: { signal?: AbortSignal }) => Promise<SessionInfo[]>>().mockResolvedValue([]),
      },
      ...(options.navigateToWorkspace === undefined ? {} : { navigateToWorkspace: options.navigateToWorkspace }),
      ...(options.beginNavigationOperation === undefined ? {} : { beginNavigationOperation: options.beginNavigationOperation }),
      onBackgroundError: (message, error) => { backgroundErrors.push({ message, error }); },
      topologyRefreshDebounceMs: options.topologyRefreshDebounceMs ?? 0,
    },
  );
  return { controller, state: () => state, clearActiveSession, updateUrl, backgroundErrors, setState };
}

afterEach(async () => {
  vi.useRealTimers();
  await localization.setPreferences({ language: "en", formatLocale: "en" });
});

describe("WorkspaceController localized feedback", () => {
  it.each(["workspace", "session"] as const)("retains live missing %s feedback with raw identifiers", async (kind) => {
    const repo = project("p1", "/repo");
    const main = workspace(repo.id, repo.path, { isMain: true });
    const test = harness({ projects: [repo], selectedProject: repo }, () => Promise.resolve(kind === "workspace" ? [] : [main]));
    const id = "raw-id/日本語";
    const result = kind === "workspace"
      ? await test.controller.selectProject(repo, { workspaceId: id })
      : await test.controller.selectWorkspace(main, { sessionId: id });
    const notice = Object.values(test.state().browserErrors)[0];
    if (notice === undefined) throw new Error("Expected missing target banner");
    expect(typeof result === "function" ? result() : result).toBe(`${kind === "workspace" ? "Workspace" : "Session"} not found: ${id}`);
    expect(notice.scope.kind).toBe(kind === "workspace" ? "project" : "workspace");
    const identity = notice.message;
    for (const language of ["en-XA", "ar-XB"]) {
      await localization.setPreferences({ language, formatLocale: "en" });
      expect(notice.message).toBe(identity);
      expect(notice.displayMessage?.()).not.toBe(identity);
      expect(notice.displayMessage?.()).toContain(id);
      expect(typeof result).toBe("function");
      expect(typeof result === "function" ? result() : result).toBe(notice.displayMessage?.());
    }
  });

  it.each([false, true])("localizes only the empty degraded fallback (provider detail: %s)", async (hasDetail) => {
    const repo = project("p1", "/repo");
    // Identical text must not make a provider diagnostic opt in to translation.
    const diagnostic = "Workspace authority is degraded";
    const test = harness({ projects: [repo] }, () => Promise.resolve([]), {
      loadWorkspaceResolution: () => Promise.resolve({
        projectId: repo.id, status: "degraded", workspaces: [],
        diagnostics: hasDetail ? [{ code: "list-failed", tier: "primary", pluginId: "git", message: diagnostic }] : [],
      }),
    });
    const result = await test.controller.selectProject(repo);
    expect(typeof result === "function" ? result() : result).toBe(`Error: ${diagnostic}`);
    const notice = Object.values(test.state().browserErrors)[0];
    if (notice === undefined) throw new Error("Expected provider failure banner");
    for (const language of ["en-XA", "ar-XB"]) {
      await localization.setPreferences({ language, formatLocale: "en" });
      if (hasDetail) {
        expect(notice.displayMessage).toBeUndefined();
        expect(notice.message).toBe(`Error: ${diagnostic}`);
      } else {
        expect(notice.displayMessage?.()).not.toBe(notice.message);
        expect(typeof result === "function" ? result() : result).toBe(notice.displayMessage?.());
      }
    }
  });

  it("exposes a live browser-owned error when refresh cannot find a project", async () => {
    const test = harness({}, () => Promise.resolve([]));
    const error: unknown = await test.controller.refreshProjectWorkspaces("missing").catch((failure: unknown) => failure);
    expect(error).toBeInstanceOf(Error);
    expect(String(error)).toBe("Error: Project not found");
    for (const language of ["en-XA", "ar-XB"]) {
      await localization.setPreferences({ language, formatLocale: "en" });
      expect(String(error)).not.toBe("Error: Project not found");
    }
  });
});

describe("WorkspaceController resolution state", () => {
  it.each(["folder", "provider", "degraded"] as const)("retains %s resolution during project selection", async (status) => {
    const repo = project("p1", "/repo/subdir");
    const folder = workspace(repo.id, repo.path, { isMain: true });
    const resolution: WorkspaceProviderResolution = {
      projectId: repo.id, status, workspaces: status === "degraded" ? [] : [folder],
      ...(status === "provider" ? { ownerPluginId: "git" } : {}),
      diagnostics: status === "degraded" ? [{ code: "list-failed", tier: "primary", pluginId: "git", message: "Git is temporarily unavailable" }] : [],
    };
    const test = harness({ projects: [repo] }, vi.fn(), {
      loadWorkspaceResolution: vi.fn().mockResolvedValue(resolution),
    });

    const error = await test.controller.selectProject(repo);

    expect(test.state().workspaceResolution).toBe(resolution);
    if (status === "degraded") {
      expect(error).toContain("Git is temporarily unavailable");
      expect(test.state().selectedWorkspace).toBeUndefined();
    } else {
      expect(error).toBeUndefined();
      expect(test.state().selectedWorkspace?.path).toBe("/repo/subdir");
    }
    test.controller.clearSelection();
    expect(test.state().workspaceResolution).toBeUndefined();
  });
});

describe("WorkspaceController route selection freshness", () => {
  it("keeps the newest project and workspace after overlapping project responses complete out of order", async () => {
    const firstProject = project("p1", "/first");
    const secondProject = project("p2", "/second");
    const firstWorkspace = workspace(firstProject.id, firstProject.path, { isMain: true });
    const secondWorkspace = workspace(secondProject.id, secondProject.path, { isMain: true });
    const pending = new Map<string, (workspaces: Workspace[]) => void>();
    const loadWorkspaces = vi.fn((projectId: string) => new Promise<Workspace[]>((resolve) => {
      pending.set(projectId, resolve);
    }));
    let route: TestNavigationRoute = { machine: "local", project: firstProject.id, workspace: firstWorkspace.id, view: "chat", tool: "core:workspace.terminal" };
    const beginNavigationOperation = (scope: readonly NavigationScope[]): NavigationFreshness => {
      const expected = { ...route };
      return {
        generation: 0,
        scope,
        isCurrent: () => scope.every((field) => route[field] === expected[field]),
      };
    };
    const test = harness(
      {
        selectedMachine: machine("local"),
        projects: [firstProject, secondProject],
      },
      loadWorkspaces,
      { beginNavigationOperation },
    );

    const firstSelection = test.controller.selectProject(firstProject);
    route = { ...route, project: secondProject.id, workspace: secondWorkspace.id };
    const secondSelection = test.controller.selectProject(secondProject);

    pending.get(secondProject.id)?.([secondWorkspace]);
    await vi.waitFor(() => { expect(test.state().selectedWorkspace?.id).toBe(secondWorkspace.id); });
    pending.get(firstProject.id)?.([firstWorkspace]);
    await Promise.all([firstSelection, secondSelection]);

    expect(test.state().selectedProject?.id).toBe(secondProject.id);
    expect(test.state().selectedWorkspace?.id).toBe(secondWorkspace.id);
    expect(test.state().workspaces).toEqual([secondWorkspace]);
  });

  it("allows completion when only a view outside the selection scope changes", async () => {
    const repo = project("p1", "/repo");
    const main = workspace(repo.id, repo.path, { isMain: true });
    let resolveWorkspaces: ((workspaces: Workspace[]) => void) | undefined;
    const loadWorkspaces = vi.fn().mockReturnValue(new Promise<Workspace[]>((resolve) => { resolveWorkspaces = resolve; }));
    let route: TestNavigationRoute = { machine: "local", project: repo.id, view: "chat" };
    const expected = { ...route };
    const navigation: NavigationFreshness = {
      generation: 1,
      scope: ["machine", "project", "workspace", "session"],
      isCurrent: () => route.machine === expected.machine
        && route.project === expected.project
        && route.workspace === expected.workspace
        && route.session === expected.session,
    };
    const test = harness({ selectedMachine: machine("local"), projects: [repo] }, loadWorkspaces);

    const selection = test.controller.selectProject(repo, { navigation });
    route = { ...route, view: "workspace" };
    resolveWorkspaces?.([main]);
    await selection;

    expect(test.state().selectedProject).toBe(repo);
    expect(test.state().selectedWorkspace).toBe(main);
    expect(test.state().workspaces).toEqual([main]);
  });

  it("retains a stale project-load failure under its originating scope", async () => {
    const repo = project("p1", "/repo");
    let rejectWorkspaces: ((error: unknown) => void) | undefined;
    const loadWorkspaces = vi.fn().mockReturnValue(new Promise<Workspace[]>((_resolve, reject) => { rejectWorkspaces = reject; }));
    let navigationCurrent = true;
    const navigation: NavigationFreshness = {
      generation: 1,
      scope: ["machine", "project", "workspace", "session"],
      isCurrent: () => navigationCurrent,
    };
    const test = harness({ selectedMachine: machine("local"), projects: [repo] }, loadWorkspaces);

    const selection = test.controller.selectProject(repo, { navigation });
    navigationCurrent = false;
    rejectWorkspaces?.(new Error("origin project unavailable"));
    await selection;

    const scope = projectBrowserErrorScope("local", repo.id);
    expect(test.state().browserErrors[browserErrorScopeKey(scope)]?.message).toBe("Error: origin project unavailable");
  });

  it("retains a stale workspace-load failure under its originating scope", async () => {
    const repo = project("p1", "/repo");
    const main = workspace(repo.id, repo.path, { isMain: true });
    let rejectSessions: ((error: unknown) => void) | undefined;
    const loadSessions = vi.fn().mockReturnValue(new Promise<SessionInfo[]>((_resolve, reject) => { rejectSessions = reject; }));
    let navigationCurrent = true;
    const navigation: NavigationFreshness = {
      generation: 1,
      scope: ["machine", "project", "workspace", "session"],
      isCurrent: () => navigationCurrent,
    };
    const test = harness(
      { selectedMachine: machine("local"), projects: [repo], selectedProject: repo },
      vi.fn().mockResolvedValue([main]),
      { loadSessions },
    );

    const selection = test.controller.selectWorkspace(main, { navigation });
    navigationCurrent = false;
    rejectSessions?.(new Error("origin workspace unavailable"));
    await selection;

    const scope = workspaceBrowserErrorScope("local", repo.id, main.id);
    expect(test.state().browserErrors[browserErrorScopeKey(scope)]?.message).toBe("Error: origin workspace unavailable");
  });

  it("discards completion when a workspace URL field inside the selection scope changes", async () => {
    const repo = project("p1", "/repo");
    const main = workspace(repo.id, repo.path, { isMain: true });
    let resolveWorkspaces: ((workspaces: Workspace[]) => void) | undefined;
    const loadWorkspaces = vi.fn().mockReturnValue(new Promise<Workspace[]>((resolve) => { resolveWorkspaces = resolve; }));
    let workspaceRoute = "requested-workspace";
    const navigation: NavigationFreshness = {
      generation: 1,
      scope: ["machine", "project", "workspace", "session"],
      isCurrent: () => workspaceRoute === "requested-workspace",
    };
    const test = harness({ selectedMachine: machine("local"), projects: [repo] }, loadWorkspaces);

    const selection = test.controller.selectProject(repo, { workspaceId: main.id, navigation });
    workspaceRoute = "newer-workspace";
    resolveWorkspaces?.([main]);
    await selection;

    expect(test.state().selectedProject).toBe(repo);
    expect(test.state().selectedWorkspace).toBeUndefined();
    expect(test.state().workspaces).toEqual([]);
  });
});

describe("WorkspaceController.refreshSelectedProjectTopology", () => {
  it("retains healthy topology and conversation state when background discovery is degraded", async () => {
    const selectedProject = project("p", "/repo");
    const selectedWorkspace = workspace("p", "/repo/feature");
    const selectedSession = session(selectedWorkspace.path);
    const workspaces = [selectedWorkspace];
    const test = harness({
      projects: [selectedProject], selectedProject, selectedWorkspace, selectedSession,
      workspaces, workspacesByProjectId: { p: workspaces },
    }, vi.fn<LoadWorkspaces>().mockResolvedValue([]), {
      loadWorkspaceResolution: vi.fn<NonNullable<WorkspaceControllerDependencies["api"]>["workspaceResolution"]>().mockResolvedValue({
        projectId: "p", status: "degraded", workspaces: [],
        diagnostics: [{ code: "list-failed", tier: "primary", pluginId: "git", message: "Git is temporarily unavailable" }],
      }),
    });

    await test.controller.refreshSelectedProjectTopology();

    expect(test.state().workspaceResolution?.status).toBe("degraded");
    expect(test.state().workspaceResolution?.diagnostics[0]?.message).toBe("Git is temporarily unavailable");
    expect(test.state().workspaces).toBe(workspaces);
    expect(test.state().workspacesByProjectId["p"]).toBe(workspaces);
    expect(test.state().selectedWorkspace).toBe(selectedWorkspace);
    expect(test.state().selectedSession).toBe(selectedSession);
    expect(test.clearActiveSession).not.toHaveBeenCalled();
    expect(test.updateUrl).not.toHaveBeenCalled();
    expect(test.backgroundErrors[0]?.error).toEqual(new Error("Git is temporarily unavailable"));
  });

  it("surfaces a worktree created outside PI WEB in both the selected list and the per-project cache", async () => {
    const repo = project("p1", "/repo");
    const main = workspace(repo.id, repo.path, { isMain: true });
    const created = workspace(repo.id, "/repo-feature");
    const loadWorkspaces = vi.fn().mockResolvedValue([main, created]);
    const test = harness(
      {
        selectedMachine: machine("local"),
        projects: [repo],
        selectedProject: repo,
        selectedWorkspace: main,
        workspaces: [main],
        workspacesByProjectId: { [repo.id]: [main] },
      },
      loadWorkspaces,
    );

    await test.controller.refreshSelectedProjectTopology();

    expect(loadWorkspaces).toHaveBeenCalledWith(repo.id, "local", undefined);
    expect(test.state().workspaces).toEqual([main, created]);
    expect(test.state().workspacesByProjectId[repo.id]).toEqual([main, created]);
  });

  it("preserves the selection and workspace-scoped state when the selected workspace still exists", async () => {
    const repo = project("p1", "/repo");
    const main = workspace(repo.id, repo.path, { isMain: true });
    const selected = workspace(repo.id, "/repo-feature");
    const loadWorkspaces = vi.fn().mockResolvedValue([main, selected, workspace(repo.id, "/repo-other")]);
    const test = harness(
      {
        selectedMachine: machine("local"),
        projects: [repo],
        selectedProject: repo,
        selectedWorkspace: selected,
        workspaces: [main, selected],
        workspacesByProjectId: { [repo.id]: [main, selected] },
        selectedSession: session(selected.path),
        sessions: [session(selected.path)],
      },
      loadWorkspaces,
    );
    const before = test.state();

    await test.controller.refreshSelectedProjectTopology();

    const after = test.state();
    expect(after.selectedWorkspace).toBe(selected);
    expect(after.selectedSession).toBe(before.selectedSession);
    expect(after.sessions).toBe(before.sessions);
    expect(test.clearActiveSession).not.toHaveBeenCalled();
    expect(test.updateUrl).not.toHaveBeenCalled();
  });

  it("leaves the selection alone when the selected workspace disappeared", async () => {
    const repo = project("p1", "/repo");
    const main = workspace(repo.id, repo.path, { isMain: true });
    const removed = workspace(repo.id, "/repo-gone");
    const loadWorkspaces = vi.fn().mockResolvedValue([main]);
    const test = harness(
      {
        selectedMachine: machine("local"),
        projects: [repo],
        selectedProject: repo,
        selectedWorkspace: removed,
        workspaces: [main, removed],
        workspacesByProjectId: { [repo.id]: [main, removed] },
      },
      loadWorkspaces,
    );

    await test.controller.refreshSelectedProjectTopology();

    expect(test.state().selectedWorkspace).toBe(removed);
    expect(test.state().workspaces).toEqual([main]);
    expect(test.clearActiveSession).not.toHaveBeenCalled();
  });

  it("discards a response for a project the user has since left", async () => {
    const repo = project("p1", "/repo");
    const other = project("p2", "/other");
    const main = workspace(repo.id, repo.path, { isMain: true });
    const created = workspace(repo.id, "/repo-feature");
    let resolveWorkspaces: ((workspaces: Workspace[]) => void) | undefined;
    const loadWorkspaces = vi.fn().mockReturnValue(new Promise<Workspace[]>((resolve) => { resolveWorkspaces = resolve; }));
    const test = harness(
      {
        selectedMachine: machine("local"),
        projects: [repo, other],
        selectedProject: repo,
        selectedWorkspace: main,
        workspaces: [main],
        workspacesByProjectId: { [repo.id]: [main] },
      },
      loadWorkspaces,
    );

    const pending = test.controller.refreshSelectedProjectTopology();
    test.setState({ selectedProject: other, selectedWorkspace: undefined, workspaces: [] });
    resolveWorkspaces?.([main, created]);
    await pending;

    expect(test.state().workspaces).toEqual([]);
    expect(test.state().workspacesByProjectId[repo.id]).toEqual([main]);
  });

  it("discards a response after the selected machine changed", async () => {
    const repo = project("p1", "/repo");
    const main = workspace(repo.id, repo.path, { isMain: true });
    let resolveWorkspaces: ((workspaces: Workspace[]) => void) | undefined;
    const loadWorkspaces = vi.fn().mockReturnValue(new Promise<Workspace[]>((resolve) => { resolveWorkspaces = resolve; }));
    const test = harness(
      {
        selectedMachine: machine("local"),
        projects: [repo],
        selectedProject: repo,
        selectedWorkspace: main,
        workspaces: [main],
        workspacesByProjectId: { [repo.id]: [main] },
      },
      loadWorkspaces,
    );

    const pending = test.controller.refreshSelectedProjectTopology();
    test.setState({ selectedMachine: machine("remote") });
    resolveWorkspaces?.([main, workspace(repo.id, "/repo-feature")]);
    await pending;

    expect(test.state().workspaces).toEqual([main]);
    expect(test.state().workspacesByProjectId[repo.id]).toEqual([main]);
  });

  it("reports a failed refresh to the background error sink without painting an error banner", async () => {
    const repo = project("p1", "/repo");
    const main = workspace(repo.id, repo.path, { isMain: true });
    const failure = new Error("git worktree list failed");
    const loadWorkspaces = vi.fn().mockRejectedValue(failure);
    const test = harness(
      {
        selectedMachine: machine("local"),
        projects: [repo],
        selectedProject: repo,
        selectedWorkspace: main,
        workspaces: [main],
        workspacesByProjectId: { [repo.id]: [main] },
      },
      loadWorkspaces,
    );

    await test.controller.refreshSelectedProjectTopology();

    expect(test.state().error).toBe("");
    expect(test.state().workspaces).toEqual([main]);
    expect(test.backgroundErrors).toEqual([{ message: `Failed to refresh workspaces for project ${repo.id} on local`, error: failure }]);
  });

  it("re-points the selected workspace when its provider-authored label changed outside PI WEB", async () => {
    const repo = project("p1", "/repo");
    const main = workspace(repo.id, repo.path, { isMain: true });
    const selected = { ...workspace(repo.id, "/repo-feature"), label: "feature-a" };
    const switched = { ...selected, label: "feature-b" };
    const loadWorkspaces = vi.fn().mockResolvedValue([main, switched]);
    const test = harness(
      {
        selectedMachine: machine("local"),
        projects: [repo],
        selectedProject: repo,
        selectedWorkspace: selected,
        workspaces: [main, selected],
        workspacesByProjectId: { [repo.id]: [main, selected] },
        selectedSession: session(selected.path),
      },
      loadWorkspaces,
    );

    await test.controller.refreshSelectedProjectTopology();

    // Same workspace (same id/path), so the session must survive; only the stale label moves.
    expect(test.state().selectedWorkspace).toEqual(switched);
    expect(test.state().selectedWorkspace?.id).toBe(selected.id);
    expect(test.state().selectedSession).toBeDefined();
    expect(test.clearActiveSession).not.toHaveBeenCalled();
  });

  it.each([
    {
      field: "provider id",
      refresh: (selected: Workspace): Workspace => ({
        ...selected,
        provider: { ...requireWorkspaceProvider(selected), pluginId: "replacement" },
      }),
    },
    {
      field: "provider remove capability",
      refresh: (selected: Workspace): Workspace => ({
        ...selected,
        provider: {
          ...requireWorkspaceProvider(selected),
          capabilities: { ...requireWorkspaceProvider(selected).capabilities, remove: true },
        },
      }),
    },
    {
      field: "provider public metadata",
      refresh: (selected: Workspace): Workspace => ({
        ...selected,
        provider: {
          ...requireWorkspaceProvider(selected),
          metadata: { nested: { marker: "current" }, list: [1, true] },
        },
      }),
    },
    {
      field: "effective config",
      refresh: (selected: Workspace): Workspace => ({
        ...selected,
        effectiveConfig: { uploads: { defaultFolder: "current-uploads" } },
      }),
    },
  ])("refreshes changed $field without resetting the selected session", async ({ refresh }) => {
    const repo = project("p1", "/repo");
    const main = workspace(repo.id, repo.path, { isMain: true });
    const selected = workspace(repo.id, "/repo-feature", {
      provider: {
        pluginId: "owner",
        capabilities: { remove: false },
        metadata: { nested: { marker: "old" }, list: [1, true] },
      },
      effectiveConfig: { uploads: { defaultFolder: "old-uploads" } },
    });
    const refreshed = refresh(selected);
    const test = harness(
      {
        selectedMachine: machine("local"),
        projects: [repo],
        selectedProject: repo,
        selectedWorkspace: selected,
        workspaces: [main, selected],
        workspacesByProjectId: { [repo.id]: [main, selected] },
        selectedSession: session(selected.path),
      },
      vi.fn().mockResolvedValue([main, refreshed]),
    );

    await test.controller.refreshSelectedProjectTopology();

    expect(test.state().selectedWorkspace).toBe(refreshed);
    expect(test.state().selectedSession).toBeDefined();
    expect(test.clearActiveSession).not.toHaveBeenCalled();
  });

  it("refreshes a changed removal precondition without resetting the selected session", async () => {
    const repo = project("p1", "/repo");
    const main = workspace(repo.id, repo.path, { isMain: true });
    const selected = workspace(repo.id, "/repo-feature", {
      removal: { actionLabel: "Disconnect", confirmation: "Disconnect old view?", precondition: "old-removal" },
    });
    const refreshed = {
      ...selected,
      removal: { actionLabel: "Disconnect", confirmation: "Disconnect old view?", precondition: "current-removal" },
    };
    const test = harness(
      {
        selectedMachine: machine("local"),
        projects: [repo],
        selectedProject: repo,
        selectedWorkspace: selected,
        workspaces: [main, selected],
        workspacesByProjectId: { [repo.id]: [main, selected] },
        selectedSession: session(selected.path),
      },
      vi.fn().mockResolvedValue([main, refreshed]),
    );

    await test.controller.refreshSelectedProjectTopology();

    expect(test.state().selectedWorkspace).toEqual(refreshed);
    expect(test.state().selectedSession).toBeDefined();
    expect(test.clearActiveSession).not.toHaveBeenCalled();
  });

  it("leaves the selected workspace object untouched when the refresh returns an identical snapshot", async () => {
    const repo = project("p1", "/repo");
    const main = workspace(repo.id, repo.path, { isMain: true });
    const selected = workspace(repo.id, "/repo-feature", {
      provider: {
        pluginId: "owner",
        capabilities: { remove: true },
        metadata: { nested: [1, { ready: true }] },
      },
      removal: { actionLabel: "Disconnect", confirmation: "Disconnect?", precondition: "v1.current" },
      effectiveConfig: { uploads: { defaultFolder: "uploads" } },
    });
    // Fresh, deeply equal objects, exactly what a real HTTP response produces every resume.
    const equalSelected = workspace(repo.id, "/repo-feature", {
      provider: {
        pluginId: "owner",
        capabilities: { remove: true },
        metadata: { nested: [1, { ready: true }] },
      },
      removal: { actionLabel: "Disconnect", confirmation: "Disconnect?", precondition: "v1.current" },
      effectiveConfig: { uploads: { defaultFolder: "uploads" } },
    });
    const loadWorkspaces = vi.fn().mockResolvedValue([{ ...main }, equalSelected]);
    const test = harness(
      {
        selectedMachine: machine("local"),
        projects: [repo],
        selectedProject: repo,
        selectedWorkspace: selected,
        workspaces: [main, selected],
        workspacesByProjectId: { [repo.id]: [main, selected] },
      },
      loadWorkspaces,
    );

    await test.controller.refreshSelectedProjectTopology();

    // Identity preserved: an unchanged resume must not churn selected-workspace identity
    // into state, or every focus would re-render surfaces keyed on this object.
    expect(test.state().selectedWorkspace).toBe(selected);
  });

  it("debounces rapid topology refresh bursts before opening a request", async () => {
    vi.useFakeTimers();
    const repo = project("p1", "/repo");
    const main = workspace(repo.id, repo.path, { isMain: true });
    const loadWorkspaces = vi.fn().mockResolvedValue([main]);
    const test = harness(
      {
        selectedMachine: machine("local"),
        projects: [repo],
        selectedProject: repo,
        selectedWorkspace: main,
        workspaces: [main],
        workspacesByProjectId: { [repo.id]: [main] },
      },
      loadWorkspaces,
      { topologyRefreshDebounceMs: 25 },
    );

    const resumeRefresh = test.controller.refreshSelectedProjectTopology();
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(20);
    const appDataRefresh = test.controller.refreshSelectedProjectTopology();
    await vi.advanceTimersByTimeAsync(24);

    expect(loadWorkspaces).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    await Promise.all([resumeRefresh, appDataRefresh]);

    expect(loadWorkspaces).toHaveBeenCalledOnce();
  });

  it("serializes overlapping refreshes so an earlier response cannot overwrite a newer list", async () => {
    const repo = project("p1", "/repo");
    const main = workspace(repo.id, repo.path, { isMain: true });
    const created = workspace(repo.id, "/repo-feature");
    const gates: ((workspaces: Workspace[]) => void)[] = [];
    let inFlight = 0;
    let maxInFlight = 0;
    const loadWorkspaces = vi.fn(() => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      return new Promise<Workspace[]>((resolve) => {
        gates.push((workspaces) => { inFlight -= 1; resolve(workspaces); });
      });
    });
    const test = harness(
      {
        selectedMachine: machine("local"),
        projects: [repo],
        selectedProject: repo,
        selectedWorkspace: main,
        workspaces: [main],
        workspacesByProjectId: { [repo.id]: [main] },
      },
      loadWorkspaces,
    );

    const resumeRefresh = test.controller.refreshSelectedProjectTopology();
    await Promise.resolve();
    const appDataRefresh = test.controller.refreshSelectedProjectTopology();
    await Promise.resolve();

    // The second caller does not open its own request while the first is in flight; it gets
    // one trailing pass afterwards. Without this, two responses race and the slower-but-older
    // one can land last, making a just-created worktree disappear again.
    expect(maxInFlight).toBe(1);
    gates[0]?.([main]);
    await vi.waitFor(() => { expect(gates).toHaveLength(2); });
    gates[1]?.([main, created]);
    await Promise.all([resumeRefresh, appDataRefresh]);

    // The last response wins, so the newly created worktree stays visible.
    expect(test.state().workspaces).toEqual([main, created]);
  });

  it.each(["topology", "project"] as const)("does not let an older %s refresh restore a deleted workspace", async (source) => {
    const repo = project("p1", "/repo");
    const main = workspace(repo.id, repo.path, { isMain: true });
    const removed = workspace(repo.id, "/repo-gone");
    let resolveOldList!: (workspaces: Workspace[]) => void;
    const oldList = new Promise<Workspace[]>((resolve) => { resolveOldList = resolve; });
    const loadWorkspaces = vi.fn<LoadWorkspaces>()
      .mockReturnValueOnce(oldList)
      .mockResolvedValue([main]);
    const test = harness({
      projects: [repo], selectedProject: repo, selectedWorkspace: main,
      workspaces: [main, removed], workspacesByProjectId: { [repo.id]: [main, removed] },
    }, loadWorkspaces);

    const oldRefresh = source === "topology"
      ? test.controller.refreshSelectedProjectTopology()
      : test.controller.refreshProjectWorkspaces(repo.id);
    await vi.waitFor(() => { expect(loadWorkspaces).toHaveBeenCalledOnce(); });
    await test.controller.refreshAfterWorkspaceDeleted(repo.id, removed.id);
    expect(test.state().workspaces).toEqual([main]);

    resolveOldList([main, removed]);
    await oldRefresh;

    expect(test.state().workspaces).toEqual([main]);
    expect(test.state().workspacesByProjectId[repo.id]).toEqual([main]);
    expect(test.state().selectedWorkspace).toBe(main);
    expect(test.clearActiveSession).not.toHaveBeenCalled();
  });

  it("does not let superseded deletion reconciliation publish a list or navigate", async () => {
    const repo = project("p1", "/repo");
    const main = workspace(repo.id, repo.path, { isMain: true });
    const removed = workspace(repo.id, "/repo-gone");
    const created = workspace(repo.id, "/repo-new");
    let resolveDeletionList!: (workspaces: Workspace[]) => void;
    const deletionList = new Promise<Workspace[]>((resolve) => { resolveDeletionList = resolve; });
    const loadWorkspaces = vi.fn<LoadWorkspaces>()
      .mockReturnValueOnce(deletionList)
      .mockResolvedValue([main, created]);
    const navigateToWorkspace = vi.fn().mockResolvedValue(true);
    const test = harness({
      projects: [repo], selectedProject: repo, selectedWorkspace: removed,
      workspaces: [main, removed], workspacesByProjectId: { [repo.id]: [main, removed] },
    }, loadWorkspaces, { navigateToWorkspace });

    const deleting = test.controller.refreshAfterWorkspaceDeleted(repo.id, removed.id);
    await test.controller.refreshSelectedProjectTopology();
    resolveDeletionList([main]);
    await deleting;

    expect(test.state().workspaces).toEqual([main, created]);
    expect(test.state().workspacesByProjectId[repo.id]).toEqual([main, created]);
    expect(navigateToWorkspace).not.toHaveBeenCalled();
    expect(test.clearActiveSession).not.toHaveBeenCalled();
  });

  it("does not leave a selected workspace that exists despite a completed removal run", async () => {
    const repo = project("p1", "/repo");
    const main = workspace(repo.id, repo.path, { isMain: true });
    const recreated = workspace(repo.id, "/repo-feature");
    const navigateToWorkspace = vi.fn().mockResolvedValue(true);
    const test = harness({
      projects: [repo], selectedProject: repo, selectedWorkspace: recreated,
      workspaces: [main, recreated], workspacesByProjectId: { [repo.id]: [main, recreated] },
    }, vi.fn().mockResolvedValue([main, recreated]), { navigateToWorkspace });

    await test.controller.refreshAfterWorkspaceDeleted(repo.id, recreated.id);

    expect(test.state().selectedWorkspace).toBe(recreated);
    expect(navigateToWorkspace).not.toHaveBeenCalled();
  });

  it("publishes the fallback workspace before route reconciliation selects it", async () => {
    const repo = project("p1", "/repo");
    const main = workspace(repo.id, repo.path, { isMain: true });
    const removed = workspace(repo.id, "/repo-gone");
    let selectedAtNavigation: string | undefined;
    let navigatedWorkspace: string | undefined;
    const test = harness(
      {
        selectedMachine: machine("local"),
        projects: [repo],
        selectedProject: repo,
        selectedWorkspace: removed,
        workspaces: [main, removed],
        workspacesByProjectId: { [repo.id]: [main, removed] },
        selectedSession: session(removed.path),
      },
      vi.fn().mockResolvedValue([main]),
      {
        navigateToWorkspace: (next) => {
          selectedAtNavigation = test.state().selectedWorkspace?.id;
          navigatedWorkspace = next?.id;
          test.setState({ selectedWorkspace: next, selectedSession: undefined });
          return Promise.resolve(true);
        },
      },
    );

    await test.controller.refreshAfterWorkspaceDeleted(repo.id, removed.id);

    expect(selectedAtNavigation).toBe(removed.id);
    expect(navigatedWorkspace).toBe(main.id);
    expect(test.state().selectedWorkspace?.id).toBe(main.id);
    expect(test.updateUrl).not.toHaveBeenCalled();
  });

  it("does not apply a deferred deletion reconciliation after cancellation and an A-to-B-to-A scope return", async () => {
    const repo = project("p1", "/repo");
    const otherRepo = project("p2", "/other");
    const target = workspace(repo.id, "/repo-feature");
    const fallback = workspace(repo.id, repo.path, { isMain: true });
    const other = workspace(otherRepo.id, otherRepo.path, { isMain: true });
    let resolveWorkspaces: ((workspaces: Workspace[]) => void) | undefined;
    let requestSignal: AbortSignal | undefined;
    const loadWorkspaces = vi.fn((_projectId: string, _machineId?: string, options?: { signal?: AbortSignal }) => {
      requestSignal = options?.signal;
      return new Promise<Workspace[]>((resolve) => { resolveWorkspaces = resolve; });
    });
    const test = harness(
      {
        selectedMachine: machine("local"),
        projects: [repo, otherRepo],
        selectedProject: repo,
        selectedWorkspace: target,
        workspaces: [target],
        workspacesByProjectId: { [repo.id]: [target], [otherRepo.id]: [other] },
      },
      loadWorkspaces,
    );
    const controller = new AbortController();
    let generation = 1;

    const refreshing = test.controller.refreshAfterWorkspaceDeleted(repo.id, target.id, "local", {
      signal: controller.signal,
      isCurrent: () => generation === 1,
    });
    await vi.waitFor(() => { expect(loadWorkspaces).toHaveBeenCalledOnce(); });

    controller.abort();
    generation = 2;
    test.setState({ selectedProject: otherRepo, selectedWorkspace: other, workspaces: [other] });
    test.setState({ selectedProject: repo, selectedWorkspace: target, workspaces: [target] });
    resolveWorkspaces?.([fallback]);
    await refreshing;

    expect(requestSignal?.aborted).toBe(true);
    expect(test.state().selectedWorkspace).toBe(target);
    expect(test.state().workspaces).toEqual([target]);
    expect(test.clearActiveSession).not.toHaveBeenCalled();
  });

  it("lets project navigation finish without a competing background topology request", async () => {
    const repo = project("p1", "/repo");
    const main = workspace(repo.id, repo.path, { isMain: true });
    let resolveNavigationList!: (workspaces: Workspace[]) => void;
    const navigationList = new Promise<Workspace[]>((resolve) => { resolveNavigationList = resolve; });
    const loadTopology = vi.fn(async (): Promise<WorkspaceProviderResolution> => ({
      projectId: repo.id, status: "provider", ownerPluginId: "git", diagnostics: [], workspaces: await navigationList,
    }));
    const test = harness({ projects: [repo] }, () => navigationList, { loadWorkspaceResolution: loadTopology });

    const selecting = test.controller.selectProject(repo);
    await test.controller.refreshSelectedProjectTopology();
    expect(loadTopology).toHaveBeenCalledTimes(1);
    resolveNavigationList([main]);
    await selecting;

    expect(test.state().workspaces).toEqual([main]);
    expect(test.state().selectedWorkspace).toBe(main);
    expect(test.state().isLoadingWorkspaces).toBe(false);
  });

  it("does not request anything when no project is selected", async () => {
    const loadWorkspaces = vi.fn();
    const test = harness({ selectedMachine: machine("local") }, loadWorkspaces);

    await test.controller.refreshSelectedProjectTopology();

    expect(loadWorkspaces).not.toHaveBeenCalled();
  });
});

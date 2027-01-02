import { expect, it, vi } from "vitest";
import type { PluginBrowserSessionList, PluginCatalog, PluginSessionLifecycle, PluginSessionSnapshot } from "@jmfederico/pi-web/plugin-api";
import { ProjectTreeState, TreeList } from "./treeState.js";

const target = { projectId: "project", workspaceId: "workspace" };
const idle = { id: "idle", cwd: "/workspace", archived: false, pinned: false, runtime: "idle", created: null, modified: null, archivedAt: null } satisfies PluginSessionSnapshot;

const project = { id: target.projectId, name: "Project", path: "/project" };
const main = { id: target.workspaceId, projectId: project.id, label: "Main", path: idle.cwd, isMain: true };
const other = { ...main, id: "other", path: "/other", isMain: false };
const background = { ...target, workspaceId: other.id };
const selected = { selectedProject: project, selectedWorkspace: main };
const archived = { ...idle, id: "archived", archived: true };

function treeFixture() {
  const unused = () => Promise.reject(new Error("Unexpected request"));
  const projects = vi.fn(() => Promise.resolve([project, { ...project, id: "collapsed" }]));
  const workspaces = vi.fn<PluginCatalog["workspaces"]["list"]>().mockResolvedValue([main, other]);
  const sessions = vi.fn<PluginCatalog["sessions"]["list"]>().mockImplementation(({ workspaceId }, options) =>
    Promise.resolve(options?.archived === true ? [archived] : workspaceId === other.id ? [] : [idle]));
  const state = new ProjectTreeState({
    version: 1, machineId: "machine", projects: { list: projects, get: unused },
    workspaces: { list: workspaces, get: unused }, sessions: { list: sessions, get: unused },
  }, () => undefined);
  const workspace = state.workspace(target);
  const branch = state.project(project.id);
  const requests = () => sessions.mock.calls.map(([scope, options]) => [scope.workspaceId, options?.archived]);
  return { state, projects, workspaces, sessions, workspace, branch, requests };
}

it("loads the selected branch and only the requested view, including a direct archived link", async () => {
  const { state, workspaces, requests, workspace, branch } = treeFixture();
  const link = { ...selected, selectedSession: { ...archived, busy: false, pending: false } };
  state.reveal(link);
  await Promise.all([state.projects.load(), branch.workspaces.pending, workspace.sessions.pending]);
  expect(workspaces.mock.calls.map(([id]) => id)).toEqual([project.id]);
  expect(requests()).toEqual([[main.id, true]]);
  expect(workspace.sessions.rows).toEqual([archived]);
  await state.showSessions(workspace, false);
  state.reveal({ ...link, selectedSession: { ...link.selectedSession, busy: true } });
  expect(workspace.sessions.rows).toEqual([idle]);
  expect(requests()).toEqual([[main.id, true], [main.id, false]]);
  await state.openProject(state.project("collapsed"));
  expect(workspaces.mock.calls.map(([id]) => id)).toEqual([project.id, "collapsed"]);
  expect(requests()).toHaveLength(2);
});

it("reveals the selected managed chain once, independently in each view, without opening a hidden manual parent", async () => {
  const { state, sessions, workspace } = treeFixture();
  const agent = { ...idle, id: "agent", hasParent: true, parentSessionId: idle.id, agentSubsession: true };
  const nested = { ...agent, id: "nested", parentSessionId: agent.id };
  const manual = { ...nested, id: "manual", agentSubsession: false };
  sessions.mockImplementation((_workspace, options) => Promise.resolve([idle, agent, nested, manual].map((row) => ({ ...row, archived: options?.archived === true }))));
  const link = { ...selected, selectedSession: { ...nested, busy: false, pending: false } };
  state.reveal(link);
  await workspace.sessions.pending;
  expect(workspace.current.expandedAgents).toEqual(new Set([idle.id, agent.id]));
  workspace.current.expandedAgents.delete(idle.id);
  state.reveal({ ...link, selectedSession: { ...link.selectedSession, busy: true } });
  await workspace.sessions.load(true);
  expect(workspace.current.expandedAgents.has(idle.id)).toBe(false);
  state.reveal({ ...link, selectedSession: { ...link.selectedSession, id: manual.id } });
  expect(workspace.current.expandedAgents.has(idle.id)).toBe(false);
  state.reveal({ ...link, selectedSession: { ...link.selectedSession, archived: true } });
  await workspace.sessions.pending;
  expect(workspace.archive.expandedAgents).toEqual(new Set([idle.id, agent.id]));
  expect(workspace.current.expandedAgents.has(idle.id)).toBe(false);
});

it("limits automatic replacement to visible proposed rows, even before catalog refresh", async () => {
  const { state, workspace, branch } = treeFixture();
  const session = { id: "root", label: "Root", archived: false, persistence: "persisted", messageCount: 1, created: "", modified: "",
    hasParent: false, agentSubsession: false, busy: false, attention: { activity: "idle", unread: false } } as const;
  const child = { ...session, id: "agent", hasParent: true, parentSessionId: session.id, agentSubsession: true };
  const proposal: PluginBrowserSessionList = { workspace: target, startingCount: 0, sessions: [session, child,
    { ...child, id: "fork", parentSessionId: child.id, agentSubsession: false }, { ...session, archived: true, id: "old" }] };
  expect(state.visibleSessionIds(proposal)).toEqual(["root", "fork"]);
  state.reveal(selected);
  await workspace.sessions.pending;
  workspace.current.expandedAgents.add(session.id);
  expect(state.visibleSessionIds(proposal)).toEqual(["root", "agent", "fork"]);
  workspace.current.expandedAgents.clear();
  const afterArchive = proposal.sessions.map((row) => row.id === session.id ? { ...row, archived: true } : row);
  expect(state.visibleSessionIds({ ...proposal, sessions: afterArchive })).toEqual(["agent", "fork"]);
  await state.showSessions(workspace, true);
  expect(state.visibleSessionIds(proposal)).toEqual(["old"]);
  branch.expanded = false;
  expect(state.visibleSessionIds(proposal)).toEqual([]);
});

it("limits changes to their workspace even for a new or restored ID, and defers collapsed reads", async () => {
  const { state, sessions, workspace, branch, requests, projects, workspaces } = treeFixture();
  state.reveal(selected);
  await Promise.all([branch.workspaces.pending, workspace.sessions.pending]);
  const second = state.workspace(background);
  await state.showSessions(second, false);
  sessions.mockClear();
  state.invalidateSessions({ kind: "sessions", sessionId: "new", cwds: [other.path] });
  await second.sessions.pending;
  state.invalidateSessions({ kind: "sessions", sessionId: "restored", workspace: background });
  await second.sessions.pending;
  state.invalidateSessions({ kind: "sessions", sessionId: idle.id });
  await workspace.sessions.pending;
  expect(requests()).toEqual([[other.id, false], [other.id, false], [main.id, false]]);
  sessions.mockClear();
  second.expanded = false;
  state.invalidateSessions({ kind: "sessions", workspace: background });
  expect(sessions).not.toHaveBeenCalled();
  await state.refreshTopology(project.id);
  expect(projects).not.toHaveBeenCalled();
  expect(workspaces).toHaveBeenCalledTimes(2);
  expect(requests()).toEqual([[main.id, false]]);
  sessions.mockClear();
  await state.showSessions(second, false);
  expect(requests()).toEqual([[other.id, false]]);
  sessions.mockClear();
  state.invalidateSessions({ kind: "sessions", sessionId: "unknown" });
  await Promise.all([workspace.sessions.pending, second.sessions.pending]);
  expect(requests()).toEqual([[main.id, false], [other.id, false]]);
});

it("refreshes open aliases after local and remote restores without reading unrelated workspaces", async () => {
  const { state, sessions, workspaces, requests } = treeFixture();
  const alias = { ...other, id: "alias", projectId: "linked" };
  const unrelated = { ...alias, id: "unrelated", path: "/unrelated" };
  workspaces.mockImplementation((id) => Promise.resolve(id === project.id ? [main, other] : [alias, unrelated]));
  await state.openProject(state.project(project.id));
  await state.openProject(state.project(alias.projectId));
  const source = state.workspace(background);
  const linked = state.workspace({ projectId: alias.projectId, workspaceId: alias.id });
  await state.showSessions(source, true);
  await state.showSessions(linked, false);
  await state.showSessions(state.workspace({ projectId: alias.projectId, workspaceId: unrelated.id }), false);
  sessions.mockClear();
  const restored = { ...archived, cwd: other.path, archived: false };
  sessions.mockImplementation((_target, options) => Promise.resolve(options?.archived === true ? [] : [restored]));
  await state.refreshTopology(project.id);
  await Promise.all([source.archive.pending, linked.current.pending]);
  expect(source.archive.rows).toEqual([]);
  expect(linked.current.rows).toEqual([restored]);
  expect(requests()).toEqual([[other.id, true], [alias.id, false]]);
  sessions.mockClear();
  state.invalidateSessions({ kind: "sessions", workspace: background, sessionId: "new" });
  await Promise.all([source.archive.pending, linked.current.pending]);
  expect(requests()).toEqual([[other.id, true], [alias.id, false]]);
});

it("keeps the last accepted rows on a failed refresh and prunes checks only after a successful retry", async () => {
  const { state, workspace, branch, sessions, requests } = treeFixture();
  state.reveal(selected);
  await Promise.all([branch.workspaces.pending, workspace.sessions.pending]);
  state.startSelection(workspace);
  state.selection?.checked.add(idle.id);
  let finish!: (rows: readonly PluginSessionSnapshot[]) => void;
  sessions.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; })).mockRejectedValueOnce(new Error("offline"));
  const earlier = workspace.sessions.load(true);
  const refresh = state.refresh();
  state.invalidateSessions({ kind: "sessions", workspace: target });
  finish([]);
  await Promise.all([earlier, refresh]);
  expect(requests()).toEqual([[main.id, false], [main.id, false], [main.id, false]]);
  expect(workspace.sessions.error).toBe("offline");
  expect(workspace.sessions.rows).toEqual([idle]);
  expect(state.selection?.checked.has(idle.id)).toBe(true);
  sessions.mockResolvedValueOnce([]);
  await workspace.sessions.load(true);
  expect(workspace.sessions.error).toBeUndefined();
  expect(workspace.sessions.rows).toEqual([]);
  expect(state.selection?.checked.size).toBe(0);
});

it("does not publish a late hidden archive read or retry it until it is requested again", async () => {
  const { state, workspace, branch, sessions, requests } = treeFixture();
  state.reveal(selected);
  await Promise.all([branch.workspaces.pending, workspace.sessions.pending]);
  let finish!: (rows: readonly PluginSessionSnapshot[]) => void;
  sessions.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
  const first = state.showSessions(workspace, true);
  expect(state.showSessions(workspace, true)).toBe(first);
  await state.showSessions(workspace, false);
  await state.refresh();
  finish([{ ...archived, id: "outdated" }]);
  await first;
  expect(workspace.sessions.rows).toEqual([idle]);
  expect(requests()).toEqual([[main.id, false], [main.id, true], [main.id, false], [main.id, false]]);
  await state.showSessions(workspace, true);
  expect(workspace.sessions.rows).toEqual([archived]);
  expect(sessions).toHaveBeenCalledTimes(5);
});

it("refreshes only expanded requested views and stops reading removed workspaces", async () => {
  const { state, workspace, branch, sessions, workspaces, requests } = treeFixture();
  state.reveal(selected);
  await Promise.all([branch.workspaces.pending, workspace.sessions.pending]);
  await state.showSessions(workspace, true);
  const second = state.workspace(background);
  await state.showSessions(second, false);
  sessions.mockClear();
  await state.refresh();
  expect(requests()).toEqual([[main.id, true], [other.id, false]]);
  workspaces.mockResolvedValue([main]);
  await state.refreshTopology(project.id);
  sessions.mockClear();
  await state.refresh();
  expect(requests()).toEqual([[main.id, true]]);
  branch.expanded = false;
  await state.refresh();
  expect(sessions).toHaveBeenCalledOnce();
  await state.openProject(branch);
  expect(requests()).toEqual([[main.id, true], [main.id, true]]);
});

function setup(get: PluginCatalog["sessions"]["get"], rows: readonly PluginSessionSnapshot[] = [idle]) {
  const unused = () => Promise.reject(new Error("Unexpected request"));
  const catalog: PluginCatalog = {
    version: 1, machineId: "machine",
    projects: { list: unused, get: unused },
    workspaces: { list: unused, get: unused },
    sessions: { list: () => Promise.resolve(rows), get },
  };
  const archive = vi.fn<PluginSessionLifecycle["archive"]>().mockResolvedValue(undefined);
  const service: PluginSessionLifecycle = {
    version: 1, machineId: "machine", archive,
    get: unused, pin: unused, unpin: unused, restore: unused, delete: unused,
  };
  const state = new ProjectTreeState(catalog, () => undefined);
  const workspace = state.workspace(target);
  state.startSelection(workspace);
  return { state, archive, service };
}

it("archives only checked rows after collapsing a managed group", async () => {
  const child = { ...idle, id: "child", parentSessionId: idle.id, hasParent: true, agentSubsession: true };
  const { state, archive, service } = setup(() => Promise.resolve(idle), [idle, child]);
  const workspace = state.workspace(target);
  await workspace.sessions.load();
  workspace.sessions.expandedAgents.add(idle.id);
  state.selection?.checked.add(idle.id);
  workspace.sessions.expandedAgents.delete(idle.id);
  await state.updateChecked(service, "Changed");
  expect(archive.mock.calls.map(([row]) => row.sessionId)).toEqual([idle.id]);
});

it("keeps existing rows and rereads when invalidated during an in-flight read", async () => {
  let resolve: ((rows: readonly PluginSessionSnapshot[]) => void) | undefined;
  const staleRead = new Promise<readonly PluginSessionSnapshot[]>((fulfill) => { resolve = fulfill; });
  const read = vi.fn<() => Promise<readonly PluginSessionSnapshot[]>>()
    .mockResolvedValueOnce([idle]).mockReturnValueOnce(staleRead).mockResolvedValueOnce([{ ...idle, name: "Renamed" }]);
  const list = new TreeList(read, new AbortController().signal, () => undefined);
  await list.load();
  const pending = list.load(true);
  list.invalidate();
  expect(list.load()).toBe(pending);
  expect(list.rows).toEqual([idle]);
  resolve?.([idle]);
  await pending;
  expect(list.rows).toEqual([{ ...idle, name: "Renamed" }]);
  expect(read).toHaveBeenCalledTimes(3);
});

it("rereads branches that were collapsed during a refresh when they reopen", async () => {
  const { state, workspaces, sessions, branch: project, workspace } = treeFixture();
  await project.workspaces.load();
  await workspace.sessions.load();
  await state.refresh();
  expect(workspaces).toHaveBeenCalledOnce();
  expect(sessions).toHaveBeenCalledOnce();
  await project.workspaces.load();
  await workspace.sessions.load();
  expect(workspaces).toHaveBeenCalledTimes(2);
  expect(sessions).toHaveBeenCalledTimes(2);
});

it("reports a partial batch and refuses to archive a checked session that became busy", async () => {
  const busy = { ...idle, id: "became-busy", runtime: "busy" } satisfies PluginSessionSnapshot;
  const get = vi.fn<PluginCatalog["sessions"]["get"]>().mockResolvedValueOnce(idle).mockResolvedValueOnce(busy);
  const { state, archive, service } = setup(get, [{ ...idle, archived: true }, busy]);
  state.selection?.checked.add(idle.id).add(busy.id);
  await state.updateChecked(service, "Session changed");
  expect(archive.mock.calls.map(([session]) => session)).toEqual([{ ...target, sessionId: idle.id }]);
  expect(state.result).toEqual({ archived: false, updated: 1, failed: 1, firstError: "Session changed" });
  expect(state.selection?.checked.size).toBe(0);
});

it("still accounts for a submitted session that a refresh prunes during the batch", async () => {
  const busy = { ...idle, id: "became-busy", runtime: "busy" } satisfies PluginSessionSnapshot;
  const get = vi.fn<PluginCatalog["sessions"]["get"]>().mockImplementation(({ sessionId }) => {
    // What a background refresh does once the row is no longer eligible.
    state.selection?.checked.delete(busy.id);
    return Promise.resolve(sessionId === busy.id ? busy : idle);
  });
  const { state, service } = setup(get);
  state.selection?.checked.add(idle.id).add(busy.id);
  await state.updateChecked(service, "Session changed");
  expect(state.result).toMatchObject({ updated: 1, failed: 1 });
});

it("does not start a mutation if the machine changes while the eligibility read is pending", async () => {
  let resolve: ((session: PluginSessionSnapshot) => void) | undefined;
  const pending = new Promise<PluginSessionSnapshot>((fulfill) => { resolve = fulfill; });
  const get = vi.fn<PluginCatalog["sessions"]["get"]>().mockReturnValue(pending);
  const { state, archive, service } = setup(get);
  state.selection?.checked.add(idle.id);
  const updating = state.updateChecked(service, "Session changed");
  state.dispose();
  expect(get.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  resolve?.(idle);
  await updating;
  expect(archive).not.toHaveBeenCalled();
});

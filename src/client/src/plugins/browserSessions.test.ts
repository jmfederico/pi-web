import { expect, it, vi } from "vitest";
import type { SessionInfo } from "../api";
import { initialAppState } from "../appState";
import { browserSessionList, PluginBrowserSessionsHost } from "./browserSessions";

function session(id: string, patch: Partial<SessionInfo> = {}): SessionInfo {
  return { id, cwd: "/work", path: `/private/session-files/${id}.jsonl`, firstMessage: "", messageCount: 0, created: "now", modified: "now", ...patch };
}

it("exposes browser-visible session state and parent IDs without leaking backing paths", () => {
  const state = initialAppState();
  state.selectedWorkspace = { id: "work", projectId: "project", path: "/work", label: "Work", isMain: true, effectiveConfig: {} };
  state.startingSessionCount = 1;
  const parent = session("parent", { persisted: true, name: "Parent", firstMessage: "Not part of the title" });
  state.sessions = [
    parent,
    session("child", { persisted: true, agentSubsession: true, parentSessionPath: `${parent.path}/` }),
    session("orphan", { archived: true, parentSessionPath: "/private/session-files/missing.jsonl" }),
    session("new", { persisted: false }),
  ];
  state.sessionActivities = {
    parent: { sessionId: "parent", phase: "active", label: "Working", at: "now" },
    new: { sessionId: "new", phase: "error", label: "Failed to start", at: "now" },
  };
  state.machineStatusSnapshots = { local: {
    epochId: "runtime", revision: 1, generatedAt: "now", machine: {}, projects: {}, workspaces: {}, unattributed: {},
    sessions: { parent: { "core:working": true, "core:intervention-required": true }, child: { "core:intervention-required": true } },
  } };
  const list = browserSessionList(state, "local", new Set(["parent", "orphan"]));
  expect(list).toMatchObject({ workspace: { projectId: "project", workspaceId: "work" }, startingCount: 1, sessions: [
    { id: "parent", label: "Parent", persistence: "persisted", hasParent: false, busy: true, attention: { unread: true, activity: "needs-input" } },
    { id: "child", parentSessionId: "parent", hasParent: true, agentSubsession: true, busy: false, attention: { activity: "needs-input" } },
    { id: "orphan", archived: true, hasParent: true, attention: { unread: false } },
    { id: "new", persistence: "transient", creation: "error" },
  ] });
  expect(list?.sessions[0]?.creation).toBeUndefined();
  expect(list?.sessions[2]?.parentSessionId).toBeUndefined();
  expect(list?.loading).toBeUndefined();
  expect(JSON.stringify(list)).not.toContain("/private/session-files");
  expect(JSON.stringify(list)).not.toContain("Not part of the title");
});

it("notifies only the target machine’s observer and revokes the service at disposal", () => {
  const state = initialAppState();
  let machineId = "local";
  state.selectedWorkspace = { id: "work", projectId: "project", path: "/work", label: "Work", isMain: true, effectiveConfig: {} };
  const source = new PluginBrowserSessionsHost(() => ({ machineId, list: browserSessionList(state, machineId, new Set()) }));
  const lifetime = new AbortController();
  const local = source.forPlugin("local", "example", lifetime.signal);
  const remote = source.forPlugin("remote", "example", lifetime.signal);
  const notified = vi.fn();
  const remoteNotified = vi.fn();
  local.subscribe(notified);
  remote.subscribe(remoteNotified);
  expect(remote.getSnapshot()).toBeUndefined();

  state.startingSessionCount = 1;
  source.notifyChanged();
  source.notifyChanged();
  expect(notified).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ startingCount: 1 }));
  expect(remoteNotified).not.toHaveBeenCalled();
  machineId = "remote";
  source.notifyChanged();
  expect(notified).toHaveBeenLastCalledWith(undefined);
  expect(remoteNotified).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ startingCount: 1 }));

  lifetime.abort();
  machineId = "local";
  source.notifyChanged();
  expect(notified).toHaveBeenCalledTimes(2);
  expect(remoteNotified).toHaveBeenCalledOnce();
  expect(() => local.getSnapshot()).toThrow(expect.objectContaining({ name: "AbortError" }));
});

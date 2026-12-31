import { expect, it } from "vitest";
import type { PluginBrowserSession } from "@jmfederico/pi-web/plugin-api";
import { agentAttention, includeHiddenAgentSelection, sessionBranches, visibleCandidateIds, visibleSessions } from "./sessionTree.js";

function session(id: string, patch: Partial<PluginBrowserSession> = {}): PluginBrowserSession {
  return { id, label: id, messageCount: 0, persistence: "persisted", archived: false, created: "", modified: "",
    hasParent: false, agentSubsession: false, busy: false, attention: { activity: "idle", unread: false }, ...patch };
}

it("places pinned roots with their descendants and retains an archived ancestor only in the current tree", () => {
  const { current, archived } = sessionBranches([
    session("recent"), session("pinned"), session("pinned-fork", { hasParent: true, parentSessionId: "pinned" }),
    session("ancestor", { archived: true }), session("fork", { hasParent: true, parentSessionId: "ancestor" }),
    session("archived", { archived: true }),
  ], ["missing", "pinned-fork", "pinned"]);
  expect(current.rows.map(({ session }) => session.id)).toEqual(["pinned", "pinned-fork", "recent", "ancestor", "fork"]);
  expect(current.pinnedCount).toBe(2);
  expect(archived.rows.map(({ session }) => session.id)).toEqual(["archived"]);
});

it("orders archived roots newest first without moving a child ahead of its parent", () => {
  const { archived } = sessionBranches([
    session("old", { archived: true, modified: "2026-01-01" }),
    session("child", { archived: true, modified: "2026-01-03", hasParent: true, parentSessionId: "new" }),
    session("new", { archived: true, modified: "2026-01-02" }),
  ], []);
  expect(archived.rows.map(({ session }) => session.id)).toEqual(["new", "child", "old"]);
});

it("hides only reachable agent children and keeps manual forks and unavailable-parent rows visible", () => {
  const { current } = sessionBranches([
    session("root"), session("agent", { parentSessionId: "root", hasParent: true, agentSubsession: true }),
    session("nested", { parentSessionId: "agent", hasParent: true, agentSubsession: true }),
    session("manual", { parentSessionId: "agent", hasParent: true }),
    session("orphan", { hasParent: true, agentSubsession: true }),
  ], []);
  expect(visibleSessions(current.rows, new Set(["agent"])).map(({ session }) => session.id)).toEqual(["root", "manual", "orphan"]);
  expect(visibleSessions(current.rows, new Set(["root", "agent"])).map(({ session }) => session.id)).toEqual(["root", "agent", "nested", "manual", "orphan"]);
  expect(current.rows.at(-1)?.missingParent).toBe(true);
  expect(current.rows.map(({ agentOffset }) => agentOffset)).toEqual([0, 12, 24, 0, 0]);
});

it("uses proposed archive state and disclosure when calculating visible replacement rows", () => {
  const parent = session("root");
  const child = session("agent", { parentSessionId: "root", hasParent: true, agentSubsession: true });
  expect(visibleCandidateIds([parent, child], new Set(["root"]), false)).toEqual(["root", "agent"]);
  expect(visibleCandidateIds([{ ...parent, archived: true }, child], new Set(), false)).toEqual(["root"]);
  const archived = [{ ...parent, archived: true }, { ...child, archived: true }];
  expect(visibleCandidateIds(archived, new Set(["root"]), false)).toEqual([]);
  expect(visibleCandidateIds(archived, new Set(["root"]), true)).toEqual(["root", "agent"]);
});

it("selects and summarizes nested hidden agents independently of manual forks", () => {
  const { current } = sessionBranches([
    session("root"),
    session("agent", { parentSessionId: "root", hasParent: true, agentSubsession: true }),
    session("nested", { parentSessionId: "agent", hasParent: true, agentSubsession: true, attention: { activity: "sending", unread: true } }),
    session("manual", { parentSessionId: "agent", hasParent: true, attention: { activity: "needs-input", unread: true } }),
  ], []);
  expect([...includeHiddenAgentSelection(current.rows, new Set(["agent"]), new Set(["root"]), "current")]).toEqual(["root", "agent", "nested"]);
  expect([...includeHiddenAgentSelection(current.rows, new Set(["root"]), new Set(["root"]), "current")]).toEqual(["root"]);
  expect(agentAttention(current.rows).get("root")).toEqual({ activity: "sending", unread: true });
});

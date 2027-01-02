import { expect, it } from "vitest";
import { managedAttention, revealAgentParents, sessionHierarchy, visibleSessions } from "./sessionHierarchy.js";

function session(id: string, parentSessionId?: string, agentSubsession = false) {
  return { id, cwd: "/main", archived: false, agentSubsession,
    ...(parentSessionId === undefined ? {} : { parentSessionId, hasParent: true }) };
}

it("promotes manual forks to the closest visible ancestor and keeps each pinned subtree together", () => {
  const fork = session("fork", "inner");
  const { rows, agentCounts, pinnedCount } = sessionHierarchy([
    session("other"), fork, session("root"), session("agent", "root", true), session("inner", "agent", true),
    session("fork-agent", "fork", true), session("sibling", "root", true), session("manual", "root"),
  ], ["fork", "root"]);
  expect(pinnedCount).toBe(7);
  expect(agentCounts.get("root")).toBe(2);
  const expanded = new Set<string>();
  const displayed = () => visibleSessions(rows, expanded).map(({ id, depth }) => [id, depth]);
  expect(displayed()).toEqual([["root", 0], ["fork", 1], ["manual", 1], ["other", 0]]);
  revealAgentParents(rows, "fork-agent", expanded);
  expect([...expanded]).toEqual(["fork"]);
  expanded.add("root");
  expect(displayed()).toEqual([["root", 0], ["agent", 1], ["fork", 2], ["fork-agent", 3], ["sibling", 1], ["manual", 1], ["other", 0]]);
  expanded.add("agent");
  expect(displayed().filter(([id]) => id === "fork")).toEqual([["fork", 3]]);
  expect(fork.parentSessionId).toBe("inner");
  const activity = managedAttention(rows, ({ id }) => ({
    activity: id === "inner" ? "needs-input" : id === "sibling" ? "working" : "idle",
    unread: id.startsWith("fork"),
  }));
  expect(activity.get("root")).toEqual({ activity: "needs-input", unread: false, busy: true });
  expect(activity.get("fork")).toEqual({ activity: "idle", unread: true });
});

it("keeps cycles, missing parents, cross-workspace links and legacy rows visible", () => {
  const sessions = [session("one", "two", true), session("two", "one", true), session("self", "self", true),
    session("missing", "gone", true), session("elsewhere", "foreign", true), { ...session("foreign"), cwd: "/other" },
    { id: "legacy", archived: false, cwd: "/main", parentSessionId: "one" }];
  const { rows, agentCounts } = sessionHierarchy(sessions);
  expect(agentCounts.size).toBe(0);
  expect(visibleSessions(rows, new Set()).map(({ id }) => id).sort()).toEqual(sessions.map(({ id }) => id).sort());
  expect(rows.filter(({ depth }) => depth > 0).map(({ id }) => id)).toEqual(["legacy"]);
});

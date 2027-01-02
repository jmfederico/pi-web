import type { PluginBrowserSession } from "@jmfederico/pi-web/plugin-api";
import { managedAttention, sessionHierarchy, visibleSessions, type SessionRow } from "../sessionHierarchy.js";

export { orderedRows, visibleSessions } from "../sessionHierarchy.js";
export type SessionGroup = "current" | "archived";
type TreeRow = SessionRow<PluginBrowserSession>;

/** Include archived ancestors of current sessions in the current tree, but never render them twice. */
export function sessionBranches(sessions: readonly PluginBrowserSession[], pins: readonly string[]) {
  const byId = new Map(sessions.map((row) => [row.id, row]));
  const currentIds = new Set<string>();
  for (const row of sessions) {
    if (row.archived) continue;
    for (let ancestor: PluginBrowserSession | undefined = row; ancestor !== undefined && !currentIds.has(ancestor.id);) {
      currentIds.add(ancestor.id);
      ancestor = ancestor.parentSessionId === undefined ? undefined : byId.get(ancestor.parentSessionId);
    }
  }
  return {
    current: branch(sessions.filter((row) => currentIds.has(row.id)), pins),
    archived: branch(sessions.filter((row) => !currentIds.has(row.id))
      .sort((a, b) => Date.parse(b.modified) - Date.parse(a.modified)), []),
  };
}

function branch(sessions: readonly PluginBrowserSession[], pins: readonly string[]) {
  const tree = sessionHierarchy(sessions, pins);
  return { ...tree, rows: tree.rows.map((row) => ({ ...row, agentOffset: row.agentDepth * 12 })) };
}

export function visibleCandidateIds(sessions: readonly PluginBrowserSession[], expanded: ReadonlySet<string>, archivedExpanded: boolean): string[] {
  const { current, archived } = sessionBranches(sessions, []);
  const rows = archivedExpanded ? [...current.rows, ...archived.rows] : current.rows;
  return visibleSessions(rows, expanded).map(({ session }) => session.id);
}

export function belongsToSessionGroup(session: PluginBrowserSession, group: SessionGroup): boolean {
  return session.archived === (group === "archived");
}

/** Selecting a collapsed agent branch includes its hidden agent descendants, but not manual forks. */
export function includeHiddenAgentSelection(rows: readonly TreeRow[], expanded: ReadonlySet<string>, ids: ReadonlySet<string>, group: SessionGroup): Set<string> {
  const selected = new Set(ids);
  if (selected.size === 0) return selected;
  const visible = new Set(visibleSessions(rows, expanded).map(({ session }) => session.id));
  const inherited = new Set(ids);
  for (const { session, agentParent } of rows) {
    if (agentParent === undefined || visible.has(session.id) || !inherited.has(agentParent)) continue;
    inherited.add(session.id);
    if (belongsToSessionGroup(session, group)) selected.add(session.id);
  }
  return selected;
}

export function agentAttention(rows: readonly TreeRow[]) {
  return managedAttention(rows, (session) => ({ ...session.attention, busy: session.busy }));
}

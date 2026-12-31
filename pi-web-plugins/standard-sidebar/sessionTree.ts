import type { PluginBrowserSession } from "@jmfederico/pi-web/plugin-api";

export type SessionGroup = "current" | "archived";

interface TreeRow {
  readonly session: PluginBrowserSession;
  readonly depth: number;
  readonly agentOffset: number;
  readonly agentParent?: string;
  readonly missingParent: boolean;
}

export function orderedRows<Row extends { readonly id: string }>(rows: readonly Row[], ids: readonly string[] = []): Row[] {
  const rank = new Map(ids.map((id, index) => [id, index]));
  return [...rows].sort((a, b) => (rank.get(a.id) ?? ids.length) - (rank.get(b.id) ?? ids.length));
}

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
  const ids = new Set(sessions.map(({ id }) => id));
  const children = new Map<string, PluginBrowserSession[]>();
  const roots: PluginBrowserSession[] = [];
  for (const row of sessions) {
    const parent = row.parentSessionId;
    if (parent === undefined || !ids.has(parent)) roots.push(row);
    else {
      const siblings = children.get(parent) ?? [];
      siblings.push(row);
      children.set(parent, siblings);
    }
  }
  const rows: TreeRow[] = [];
  const seen = new Set<string>();
  const agentCounts = new Map<string, number>();
  const visit = (session: PluginBrowserSession, depth: number, parent?: TreeRow) => {
    if (seen.has(session.id)) return;
    seen.add(session.id);
    const agentParent = session.agentSubsession ? parent : undefined;
    const agentParentId = agentParent?.session.id;
    if (agentParentId !== undefined) agentCounts.set(agentParentId, (agentCounts.get(agentParentId) ?? 0) + 1);
    const row: TreeRow = { session, depth, missingParent: parent === undefined && session.hasParent,
      agentOffset: agentParent === undefined ? 0 : agentParent.agentOffset + 12,
      ...(agentParentId === undefined ? {} : { agentParent: agentParentId }) };
    rows.push(row);
    const direct = children.get(session.id) ?? [];
    for (const child of [...direct].sort((a, b) => Number(b.agentSubsession) - Number(a.agentSubsession))) visit(child, depth + 1, row);
  };
  const pinnable = new Set(roots.filter((row) => !row.hasParent && !row.archived).map(({ id }) => id));
  const pinIds = pins.filter((id) => pinnable.has(id));
  const ordered = orderedRows(roots, pinIds);
  for (const root of ordered.slice(0, pinIds.length)) visit(root, 0);
  const pinnedCount = rows.length;
  for (const root of ordered.slice(pinIds.length)) visit(root, 0);
  return { rows, pinnedCount, agentCounts };
}

export function visibleSessions(rows: readonly TreeRow[], expanded: ReadonlySet<string>) {
  const hidden = new Set<string>();
  return rows.filter(({ session, agentParent }) => {
    if (agentParent === undefined || (expanded.has(agentParent) && !hidden.has(agentParent))) return true;
    hidden.add(session.id);
    return false;
  });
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

/** Roll up nested agent attention without folding in independently visible manual forks. */
export function agentAttention(rows: readonly TreeRow[]): ReadonlyMap<string, PluginBrowserSession["attention"]> {
  const rank = { idle: 0, working: 1, sending: 2, "needs-input": 3 } as const;
  const attention = new Map<string, PluginBrowserSession["attention"]>();
  for (const { session, agentParent } of [...rows].reverse()) {
    if (agentParent === undefined) continue;
    const nested = attention.get(session.id);
    const previous = attention.get(agentParent);
    const rolledUp = [nested, previous].reduce((highest, row) =>
      row !== undefined && rank[row.activity] > rank[highest] ? row.activity : highest, session.attention.activity);
    const unread = session.attention.unread || nested?.unread === true || previous?.unread === true;
    if (rolledUp !== "idle" || unread) attention.set(agentParent, { activity: rolledUp, unread });
  }
  return attention;
}

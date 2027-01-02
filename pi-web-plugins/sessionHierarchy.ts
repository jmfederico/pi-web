import type { PluginSessionAttention } from "@jmfederico/pi-web/plugin-api";

// Bundled into each sidebar. Callers supply a single workspace and decide which
// rows belong in the view; a parent outside that set is never followed.
interface Session {
  readonly id: string;
  readonly cwd?: string;
  readonly archived: boolean;
  readonly parentSessionId?: string;
  readonly hasParent?: boolean;
  readonly agentSubsession?: boolean;
}

export interface SessionRow<T extends Session> {
  readonly id: string;
  readonly session: T;
  readonly rootId: string;
  readonly depth: number;
  readonly agentDepth: number;
  readonly agentParent?: string;
  readonly missingParent: boolean;
}

export function orderedRows<Row extends { readonly id: string }>(rows: readonly Row[], ids: readonly string[] = []): Row[] {
  const rank = new Map(ids.map((id, index) => [id, index]));
  return [...rows].sort((a, b) => (rank.get(a.id) ?? ids.length) - (rank.get(b.id) ?? ids.length));
}

export function pinnableRoot(session: Session): boolean {
  return !session.archived && session.hasParent !== true && session.parentSessionId === undefined;
}

function knownParents<T extends Session>(byId: ReadonlyMap<string, T>) {
  const parents = new Map<string, string>();
  for (const session of byId.values()) {
    const parent = session.parentSessionId === undefined ? undefined : byId.get(session.parentSessionId);
    if (session.hasParent !== false && parent !== undefined && parent.cwd === session.cwd) parents.set(session.id, parent.id);
  }
  // Cut every edge in a cycle, not an arbitrary first one that could leave
  // other malformed members hidden. Valid children can still attach to them.
  const checked = new Set<string>();
  for (const start of parents.keys()) {
    if (checked.has(start)) continue;
    const path = new Set<string>();
    let id: string | undefined = start;
    while (id !== undefined && !checked.has(id)) {
      checked.add(id);
      path.add(id);
      id = parents.get(id);
    }
    while (id !== undefined && path.delete(id)) {
      const next = parents.get(id);
      parents.delete(id);
      id = next;
    }
  }
  return parents;
}

export function sessionHierarchy<T extends Session>(sessions: readonly T[], pins: readonly string[] = []) {
  const byId = new Map(sessions.map((session) => [session.id, session]));
  const parents = knownParents(byId);
  const children = new Map<string, T[]>();
  const roots: T[] = [];
  const agentCounts = new Map<string, number>();
  for (const session of byId.values()) {
    const parent = parents.get(session.id);
    if (parent === undefined) roots.push(session);
    else {
      const siblings = children.get(parent) ?? [];
      siblings.push(session);
      children.set(parent, siblings);
      if (session.agentSubsession === true) agentCounts.set(parent, (agentCounts.get(parent) ?? 0) + 1);
    }
  }
  const eligible = new Set(roots.filter(pinnableRoot).map(({ id }) => id));
  const pinned = new Set(pins.filter((id) => eligible.has(id)));
  const rows: SessionRow<T>[] = [];
  let pinnedCount = 0;
  const stack: { session: T; parent?: SessionRow<T> }[] = orderedRows(roots, [...pinned]).reverse().map((session) => ({ session }));
  while (stack.length > 0) {
    const entry = stack.pop();
    if (entry === undefined) break;
    const { session, parent } = entry;
    const managed = session.agentSubsession === true ? parent : undefined;
    const row: SessionRow<T> = {
      id: session.id, session, rootId: parent?.rootId ?? session.id,
      depth: parent === undefined ? 0 : parent.depth + 1,
      missingParent: parent === undefined && (session.hasParent === true || session.parentSessionId !== undefined),
      agentDepth: managed === undefined ? 0 : managed.agentDepth + 1,
      ...(managed === undefined ? {} : { agentParent: managed.id }),
    };
    rows.push(row);
    if (pinned.has(row.rootId)) pinnedCount++;
    const direct = children.get(session.id);
    if (direct === undefined) continue;
    // Visit managed children first, preserving each group's incoming order.
    direct.sort((a, b) => Number(b.agentSubsession === true) - Number(a.agentSubsession === true));
    for (const child of direct.reverse()) stack.push({ session: child, parent: row });
  }
  return { rows, pinnedCount, agentCounts };
}

export function visibleSessions<Row extends SessionRow<Session>>(rows: readonly Row[], expanded: ReadonlySet<string>): Row[] {
  const visible: Row[] = [];
  const hidden = new Set<string>();
  // Record the display depth below each real ancestor. An independently
  // visible manual fork skips hidden levels without changing its parent.
  const depths = [0];
  for (const row of rows) {
    const depth = depths[row.depth] ?? 0;
    if (row.agentParent !== undefined && (!expanded.has(row.agentParent) || hidden.has(row.agentParent))) {
      hidden.add(row.id);
      depths[row.depth + 1] = depth;
    } else {
      visible.push(row.depth === depth ? row : { ...row, depth });
      depths[row.depth + 1] = depth + 1;
    }
  }
  return visible;
}

export function revealAgentParents(rows: readonly SessionRow<Session>[], selectedId: string, expanded: Set<string>): void {
  // In preorder all ancestors precede their descendants. A manual link stops
  // the reveal because that session was already independently visible.
  let id = selectedId;
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i];
    if (row?.id !== id) continue;
    if (row.agentParent === undefined) return;
    expanded.add(row.agentParent);
    id = row.agentParent;
  }
}

type Attention = Pick<PluginSessionAttention, "activity" | "unread" | "busy">;

function hasWork(attention: Attention | undefined): boolean {
  return attention?.busy === true || attention?.activity === "working" || attention?.activity === "sending";
}

export function managedAttention<T extends Session>(rows: readonly SessionRow<T>[], read: (session: T) => Attention): ReadonlyMap<string, Attention> {
  const rank = { idle: 0, working: 1, sending: 2, "needs-input": 3 } as const;
  const attention = new Map<string, Attention>();
  for (const { session, agentParent } of [...rows].reverse()) {
    if (agentParent === undefined) continue;
    const own = read(session);
    const nested = attention.get(session.id);
    const previous = attention.get(agentParent);
    const activity = [nested, previous].reduce((highest, row) =>
      row !== undefined && rank[row.activity] > rank[highest] ? row.activity : highest, own.activity);
    const unread = own.unread || nested?.unread === true || previous?.unread === true;
    if (activity !== "idle" || unread) {
      const concurrentWork = activity === "needs-input" && [own, nested, previous].some(hasWork);
      attention.set(agentParent, { activity, unread, ...(concurrentWork ? { busy: true } : {}) });
    }
  }
  return attention;
}

import type { SessionInfo } from "./api";
import { normalizeSessionPath } from "./sessionPaths";

/** Headless fallback: current sessions with verified agent groups collapsed. */
export function sessionNavigationCandidates(sessions: SessionInfo[], { collapsed = false } = {}): SessionInfo[] {
  if (collapsed) return [];
  const byPath = new Map(sessions.map((session) => [normalizeSessionPath(session.path), session]));
  const parentOf = (session: SessionInfo) => session.parentSessionPath === undefined ? undefined : byPath.get(normalizeSessionPath(session.parentSessionPath));
  const currentIds = new Set<string>();
  for (const session of sessions) {
    if (session.archived === true) continue;
    for (let ancestor: SessionInfo | undefined = session; ancestor !== undefined && !currentIds.has(ancestor.id); ancestor = parentOf(ancestor)) {
      currentIds.add(ancestor.id);
    }
  }
  // Visit only trees with reachable roots. A malformed parent cycle must not
  // make an otherwise hidden row an incidental navigation target.
  const children = new Map<string, SessionInfo[]>();
  const queue: SessionInfo[] = [];
  for (const session of sessions) {
    if (!currentIds.has(session.id)) continue;
    const parent = parentOf(session);
    if (parent === undefined) queue.push(session);
    else {
      const siblings = children.get(parent.id) ?? [];
      siblings.push(session);
      children.set(parent.id, siblings);
    }
  }
  const visible = new Set(queue.map(({ id }) => id));
  for (const session of queue) {
    for (const child of children.get(session.id) ?? []) {
      queue.push(child);
      if (child.agentSubsession !== true) visible.add(child.id);
    }
  }
  // Preserve the host listing's recency, not tree order.
  return sessions.filter(({ id }) => visible.has(id));
}

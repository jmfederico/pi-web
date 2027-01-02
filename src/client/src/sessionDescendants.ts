import type { SessionInfo } from "./api";
import { normalizeSessionPath } from "./sessionPaths";

// The sidebar and action registry share the projection for a session list.
// Session list snapshots are replaced when membership or archive state changes.
const countsByList = new WeakMap<readonly SessionInfo[], ReadonlyMap<string, number>>();

export function unarchivedDescendantCounts(sessions: readonly SessionInfo[]): ReadonlyMap<string, number> {
  const cached = countsByList.get(sessions);
  if (cached !== undefined) return cached;

  const childrenByParentPath = new Map<string, SessionInfo[]>();
  for (const session of sessions) {
    if (session.parentSessionPath === undefined) continue;
    const parentKey = normalizeSessionPath(session.archiveTreeParentPath ?? session.parentSessionPath);
    const children = childrenByParentPath.get(parentKey) ?? [];
    children.push(session);
    childrenByParentPath.set(parentKey, children);
  }

  const countFor = (session: SessionInfo, seenPaths: Set<string>): number => {
    const sessionKey = normalizeSessionPath(session.path);
    if (seenPaths.has(sessionKey)) return 0;
    const nextSeenPaths = new Set(seenPaths);
    nextSeenPaths.add(sessionKey);
    let count = 0;
    for (const child of childrenByParentPath.get(sessionKey) ?? []) {
      if (nextSeenPaths.has(normalizeSessionPath(child.path))) continue;
      if (child.archived !== true) count += 1;
      count += countFor(child, nextSeenPaths);
    }
    return count;
  };

  const counts = new Map(sessions.map((session) => [session.id, countFor(session, new Set())]));
  countsByList.set(sessions, counts);
  return counts;
}

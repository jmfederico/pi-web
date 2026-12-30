import { isSessionActive } from "../../shared/activity";
import { CORE_STATUS_FLAGS, type StatusFlags } from "../../shared/machineStatus";
import type { SessionActivity, SessionInfo, SessionStatus } from "./api";
import { isCachedNewSessionInfo } from "./cachedNewSessions";

type SessionWorkKind = "session" | "sending" | "intervention-required";

/**
 * Resolve the activity indicator kind for a session row, or undefined when the
 * row should show no work dot. Pure so it can be unit-tested without rendering.
 *
 * Intervention takes priority over work. "sending" (client-side upload in flight)
 * takes precedence over ordinary server activity, so it can be colored distinctly to
 * signal that it is not yet propagated to workspace/machine activity. Unread
 * is not a kind: it is an attention flag resolved by `sessionRowUnread` and
 * rendered as a ring around this dot (or a filled dot when this is undefined).
 */
export function sessionRowActivityKind(
  session: SessionInfo,
  status: SessionStatus | undefined,
  activity: SessionActivity | undefined,
  sending: boolean,
  sessionFlags?: Readonly<Record<string, StatusFlags>>,
): SessionWorkKind | undefined {
  if (isCachedNewSessionInfo(session)) return undefined;
  return resolveSessionRowActivity(session, status, activity, sending, sessionFlags);
}

export function resolveSessionRowActivity(
  session: Pick<SessionInfo, "id" | "archived" | "interventionRequired">,
  status: SessionStatus | undefined,
  activity: SessionActivity | undefined,
  sending: boolean,
  sessionFlags: Readonly<Record<string, StatusFlags>> | undefined,
  catalogBusy = false,
): SessionWorkKind | undefined {
  if (session.archived === true) return undefined;
  // Complete snapshots own navigation state, including absent/cleared flags.
  // Live status and persisted listings support daemons without that projection.
  const intervention = sessionFlags !== undefined
    ? sessionFlags[session.id]?.[CORE_STATUS_FLAGS.interventionRequired] === true
    : (status?.sessionId === session.id ? status.interventionRequired : undefined) ?? session.interventionRequired;
  if (intervention === true) return "intervention-required";
  if (sending) return "sending";
  return (sessionRowIsWorking(session, status, activity, sessionFlags) || (sessionFlags === undefined && catalogBusy)) ? "session" : undefined;
}

export function sessionRowIsWorking(
  session: Pick<SessionInfo, "id">,
  status: SessionStatus | undefined,
  activity: SessionActivity | undefined,
  sessionFlags?: Readonly<Record<string, StatusFlags>>,
): boolean {
  // The complete daemon projection owns navigation activity. Live chat events
  // are only a compatibility fallback, not a second writer of this state.
  return sessionFlags === undefined
    ? isSessionActive(status, activity)
    : sessionFlags[session.id]?.[CORE_STATUS_FLAGS.working] === true;
}

/**
 * Whether a session row carries the unread attention flag. Cached-new and
 * archived sessions can never be unread: they have no server-side unread
 * completions to acknowledge.
 */
export function sessionRowUnread(session: SessionInfo, unreadSessionIds: ReadonlySet<string>): boolean {
  if (isCachedNewSessionInfo(session) || session.archived === true) return false;
  return unreadSessionIds.has(session.id);
}

export function unreadSessionCount(sessions: readonly SessionInfo[], unreadSessionIds: ReadonlySet<string>): number {
  return sessions.filter((session) => sessionRowUnread(session, unreadSessionIds)).length;
}

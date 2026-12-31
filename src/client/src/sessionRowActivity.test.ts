import { describe, expect, it } from "vitest";
import type { SessionInfo, SessionStatus } from "./api";
import { markCachedNewSessionInfo } from "./cachedNewSessions";
import { sessionRowActivityKind, sessionRowUnread, unreadSessionCount } from "./sessionRowActivity";

describe("sessionRowActivityKind", () => {
  const idle = sessionStatus("s");

  it("reports 'sending' for an uploading session, taking precedence over server activity", () => {
    expect(sessionRowActivityKind(session("s"), idle, undefined, true)).toBe("sending");
    expect(sessionRowActivityKind(session("s"), { ...idle, isStreaming: true }, undefined, true)).toBe("sending");
  });

  it("restores persisted intervention, then honors a matching live false when work resumes", () => {
    const waiting = session("s", { interventionRequired: true });
    expect(sessionRowActivityKind(waiting, undefined, undefined, false)).toBe("intervention-required");
    expect(sessionRowActivityKind(waiting, sessionStatus("other", { interventionRequired: false }), undefined, false)).toBe("intervention-required");
    expect(sessionRowActivityKind(waiting, { ...idle, interventionRequired: false, isStreaming: true }, undefined, false)).toBe("session");
    expect(sessionRowActivityKind(waiting, { ...idle, interventionRequired: false }, undefined, false, { s: { "core:intervention-required": true } })).toBe("intervention-required");
  });

  it("clears stale status and listing attention from a complete snapshot", () => {
    const waiting = session("s", { interventionRequired: true });
    const staleStatus = { ...idle, interventionRequired: true };
    expect(sessionRowActivityKind(waiting, staleStatus, undefined, false, {})).toBeUndefined();
    expect(sessionRowActivityKind(waiting, staleStatus, undefined, false, { s: { "core:working": true } })).toBe("session");
    expect(sessionRowActivityKind(waiting, staleStatus, undefined, false, { s: { "core:intervention-required": false } })).toBeUndefined();
  });

  it("prioritizes live and machine intervention over working and sending", () => {
    expect(sessionRowActivityKind(session("s"), { ...idle, interventionRequired: true }, undefined, true)).toBe("intervention-required");
    expect(sessionRowActivityKind(session("s"), undefined, undefined, false, { s: { "core:intervention-required": true, "core:working": true } })).toBe("intervention-required");
    expect(sessionRowActivityKind(session("s", { archived: true, interventionRequired: true }), undefined, undefined, false)).toBeUndefined();
  });

  it("reports 'session' for server activity when not sending", () => {
    expect(sessionRowActivityKind(session("s"), { ...idle, isStreaming: true }, undefined, false)).toBe("session");
  });

  it("uses the complete daemon projection instead of stale chat status and activity", () => {
    const staleStatus = { ...idle, isStreaming: true };
    const staleActivity = { sessionId: "s", phase: "active" as const, label: "Working", at: "now" };
    expect(sessionRowActivityKind(session("s"), staleStatus, staleActivity, false, {})).toBeUndefined();
    expect(sessionRowActivityKind(session("s"), idle, undefined, false, { s: { "core:working": true } })).toBe("session");
    expect(sessionRowActivityKind(session("s"), idle, undefined, true, {})).toBe("sending");
    // Older daemons omit the projection and retain event-based compatibility.
    expect(sessionRowActivityKind(session("s"), staleStatus, staleActivity, false, undefined)).toBe("session");
  });

  it("shows no active-work indicator for a session that is only starting up", () => {
    const startup = { sessionId: "s", phase: "active" as const, label: "Opening session", detail: "Starting the Pi session", at: "now", startup: true };

    expect(sessionRowActivityKind(session("s"), idle, startup, false)).toBeUndefined();
    // Ordinary activity is work and keeps its indicator.
    expect(sessionRowActivityKind(session("s"), idle, { sessionId: "s", phase: "active", label: "running tool", at: "now" }, false)).toBe("session");
  });

  it("reports undefined when idle and not sending, even for an unread session", () => {
    expect(sessionRowActivityKind(session("s"), idle, undefined, false)).toBeUndefined();
  });

  it("never shows an indicator for archived or cached-new sessions, even while sending", () => {
    expect(sessionRowActivityKind({ ...session("s"), archived: true }, idle, undefined, true)).toBeUndefined();
    expect(sessionRowActivityKind(markCachedNewSessionInfo(session("s")), idle, undefined, true)).toBeUndefined();
  });
});

describe("sessionRowUnread", () => {
  it("flags tracked current sessions regardless of activity state", () => {
    expect(sessionRowUnread(session("s"), new Set(["s"]))).toBe(true);
    expect(sessionRowUnread(session("s"), new Set())).toBe(false);
  });

  it("never flags archived or cached-new sessions, even when tracked as unread", () => {
    expect(sessionRowUnread({ ...session("s"), archived: true }, new Set(["s"]))).toBe(false);
    expect(sessionRowUnread(markCachedNewSessionInfo(session("s")), new Set(["s"]))).toBe(false);
  });
});

describe("unreadSessionCount", () => {
  it("counts only current persisted sessions, including busy ones", () => {
    const current = session("current");
    const archived = { ...session("archived"), archived: true, archivedAt: "2026-06-09T00:00:00.000Z" };
    const cached = markCachedNewSessionInfo(session("cached"));

    const unreadIds = new Set([current.id, archived.id, cached.id]);
    expect(unreadSessionCount([current, archived, cached], unreadIds)).toBe(1);
  });
});

function sessionStatus(sessionId: string, overrides: Partial<SessionStatus> = {}): SessionStatus {
  return {
    sessionId,
    isStreaming: false,
    isCompacting: false,
    isBashRunning: false,
    pendingMessageCount: 0,
    queuedMessages: [],
    tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    cost: 0,
    ...overrides,
  };
}

function session(id: string, overrides: Partial<SessionInfo> = {}): SessionInfo {
  return {
    id,
    path: `/sessions/${id}.jsonl`,
    cwd: "/workspace",
    created: "2026-06-09T00:00:00.000Z",
    modified: "2026-06-09T00:00:00.000Z",
    messageCount: 1,
    firstMessage: id,
    ...overrides,
  };
}

import { describe, expect, it, vi } from "vitest";
import { initialAppState } from "../appState";
import { NetworkRequestError } from "../api/http";
import type { PendingExtensionDialog, SessionStatus, SessionTranscriptSnapshot } from "../api";
import type { SessionUiEvent } from "../sessionSocket";
import { SessionController } from "./sessionController";
import { defaultApi, deferred, EmitSocket, oldSession, replacementSession, runPendingAnimationFrames, status, workspace, type AppState } from "./sessionController.testSupport";

const oldPage = {
  messages: [
    { role: "user", content: "first question" },
    { role: "assistant", content: [{ type: "text", text: "previous answer" }] },
  ],
  start: 0,
  total: 2,
};

function snapshot(overrides: Partial<SessionTranscriptSnapshot> = {}): SessionTranscriptSnapshot {
  return { page: oldPage, status: status(oldSession.id), seq: 10, partial: null, ...overrides };
}

function harness(overrides: Partial<typeof defaultApi> = {}) {
  const socket = new EmitSocket();
  let nextSnapshot = Promise.resolve(snapshot());
  let state: AppState = { ...initialAppState(), selectedWorkspace: workspace, sessions: [oldSession, replacementSession] };
  const transcriptSnapshot = vi.fn(() => nextSnapshot);
  const controller = new SessionController(
    () => state,
    (patch) => { state = { ...state, ...patch }; },
    () => undefined,
    undefined,
    { socket, api: { ...defaultApi, transcriptSnapshot, thinkingLevels: () => Promise.resolve({ levels: [] }), ...overrides } },
  );
  return {
    socket, controller, transcriptSnapshot,
    state: () => state,
    nextSnapshot: (next: Promise<SessionTranscriptSnapshot>) => { nextSnapshot = next; },
  };
}

function secondUserEvent(seq = 12): SessionUiEvent {
  return { type: "message.append", message: { role: "user", content: "second question" }, seq };
}

const twoTurns = [
  { role: "user", parts: [{ type: "text", text: "first question" }] },
  { role: "assistant", parts: [{ type: "text", text: "previous answer" }] },
  { role: "user", parts: [{ type: "text", text: "second question" }] },
  { role: "assistant", parts: [{ type: "text", text: "new answer" }] },
];

const secondQuestionPage = {
  ...oldPage,
  messages: [...oldPage.messages, { role: "user", content: "second question" }],
  total: 3,
};

const streamingStatus = { ...status(oldSession.id), isStreaming: true };
const task = { key: "task", placement: "status" as const, text: "running" };

function partial(text: string): unknown {
  return { role: "assistant", content: [{ type: "text", text }] };
}

describe("SessionController snapshot reconciliation", () => {
  it.each(["queued", "fetching"] as const)("preserves a new turn while a refresh is %s", async (phase) => {
    const h = harness();
    try {
      await h.controller.selectSession(oldSession, { updateUrl: false });
      const response = deferred<SessionTranscriptSnapshot>();
      h.nextSnapshot(response.promise);
      const refresh = h.controller.refreshSelectedSession();
      if (phase === "fetching") await Promise.resolve();
      h.socket.emit(secondUserEvent());
      h.socket.emit({ type: "assistant.delta", text: "new answer", seq: 13 });
      runPendingAnimationFrames();
      // Events stay buffered even if a paint occurs before the HTTP response.
      expect(h.state().messages).toHaveLength(2);
      response.resolve(snapshot());
      await refresh;
      runPendingAnimationFrames();
      expect(h.state().messages).toEqual(twoTurns);
    } finally {
      h.controller.dispose();
    }
  });

  it("reconciles events around both responses when a refresh requests a trailing pass", async () => {
    const h = harness();
    try {
      await h.controller.selectSession(oldSession, { updateUrl: false });
      const first = deferred<SessionTranscriptSnapshot>();
      const trailing = deferred<SessionTranscriptSnapshot>();
      const trailingStarted = deferred<undefined>();
      h.transcriptSnapshot.mockImplementationOnce(() => first.promise).mockImplementationOnce(() => {
        trailingStarted.resolve(undefined);
        return trailing.promise;
      });
      const firstRefresh = h.controller.refreshSelectedSession();
      await Promise.resolve();
      h.socket.emit(secondUserEvent());
      h.socket.emit({ type: "assistant.delta", text: "new", seq: 13 });
      const trailingRefresh = h.controller.refreshSelectedSession();
      first.resolve(snapshot());
      await trailingStarted.promise;
      h.socket.emit({ type: "assistant.delta", text: " answer", seq: 14 });
      trailing.resolve(snapshot({ page: secondQuestionPage, status: streamingStatus, seq: 13, partial: partial("new") }));
      await Promise.all([firstRefresh, trailingRefresh]);
      runPendingAnimationFrames();
      expect(h.transcriptSnapshot).toHaveBeenCalledTimes(3);
      expect(h.state().messages).toEqual(twoTurns);
    } finally {
      h.controller.dispose();
    }
  });

  it("keeps live output and dialogs visible during backoff, even when another caller requests a refresh", async () => {
    vi.useFakeTimers();
    const h = harness();
    const dialog: PendingExtensionDialog = { dialogId: "retry-dialog", kind: "confirm", title: "Continue?", askedAt: "now", runScoped: true };
    try {
      await h.controller.selectSession(oldSession, { updateUrl: false });
      const failedRead = deferred<SessionTranscriptSnapshot>();
      h.transcriptSnapshot.mockImplementationOnce(() => failedRead.promise);
      const recoveredSnapshot = snapshot({
        page: secondQuestionPage, status: { ...streamingStatus, pendingDialogs: [dialog] }, seq: 14, partial: partial("new answer"),
      });
      h.nextSnapshot(Promise.resolve(recoveredSnapshot));
      const refresh = h.controller.refreshSelectedSession(undefined, { recoverNetwork: true });
      await vi.advanceTimersByTimeAsync(0);
      h.socket.emit(secondUserEvent());
      failedRead.reject(new NetworkRequestError("Load failed"));
      await vi.advanceTimersByTimeAsync(0);
      runPendingAnimationFrames();
      expect(h.state().messages).toHaveLength(3);

      const coalesced = h.controller.refreshSelectedSession(undefined, { recoverNetwork: true });
      h.socket.emit({ type: "assistant.delta", text: "new answer", seq: 13 });
      h.socket.emit({ type: "dialog.opened", dialog, seq: 14 });
      runPendingAnimationFrames();
      expect(h.state().messages).toEqual(twoTurns);
      expect(h.state().pendingDialogs).toEqual([dialog]);
      expect(h.state().browserErrors).toEqual({});

      await vi.advanceTimersByTimeAsync(500);
      await Promise.all([refresh, coalesced]);
      runPendingAnimationFrames();
      expect(h.state().messages).toEqual(twoTurns);
      expect(h.state().pendingDialogs).toEqual([dialog]);
      expect(h.state().browserErrors).toEqual({});
    } finally {
      h.controller.dispose();
      vi.useRealTimers();
    }
  });

  it("keeps streaming events and dialogs after exhausting HTTP recovery", async () => {
    vi.useFakeTimers();
    const h = harness();
    const dialog: PendingExtensionDialog = { dialogId: "retry-dialog", kind: "confirm", title: "Continue?", askedAt: "now", runScoped: true };
    try {
      await h.controller.selectSession(oldSession, { updateUrl: false });
      h.transcriptSnapshot.mockRejectedValue(new NetworkRequestError("Load failed"));
      const refresh = h.controller.refreshSelectedSession(undefined, { recoverNetwork: true });
      await vi.advanceTimersByTimeAsync(0);
      h.socket.emit(secondUserEvent());
      h.socket.emit({ type: "assistant.delta", text: "new answer", seq: 13 });
      h.socket.emit({ type: "dialog.opened", dialog, seq: 14 });
      runPendingAnimationFrames();
      expect(h.state().messages).toEqual(twoTurns);
      expect(h.state().pendingDialogs).toEqual([dialog]);
      await vi.runAllTimersAsync();
      await refresh;
      runPendingAnimationFrames();
      expect(h.state().messages).toEqual(twoTurns);
      expect(h.state().pendingDialogs).toEqual([dialog]);
      expect(Object.values(h.state().browserErrors).map((error) => error.recovery)).toEqual(["session-refresh"]);
    } finally {
      h.controller.dispose();
      vi.useRealTimers();
    }
  });

  it("keeps events received during a failed initial join and continues streaming", async () => {
    const h = harness();
    try {
      const response = deferred<SessionTranscriptSnapshot>();
      h.nextSnapshot(response.promise);
      const joining = h.controller.selectSession(oldSession, { updateUrl: false });
      h.socket.emit(secondUserEvent());
      h.socket.emit({ type: "assistant.delta", text: "new", seq: 13 });
      response.reject(new Error("join failed"));
      await joining;
      h.socket.emit({ type: "assistant.delta", text: " answer", seq: 14 });
      runPendingAnimationFrames();
      expect(h.state().messages.slice(-2)).toEqual(twoTurns.slice(-2));
      expect(Object.values(h.state().browserErrors).map((error) => error.message)).toContain("Error: join failed");
    } finally {
      h.controller.dispose();
    }
  });

  it("does not replay a user message or partial already included in the snapshot", async () => {
    const h = harness();
    try {
      await h.controller.selectSession(oldSession, { updateUrl: false });
      const response = deferred<SessionTranscriptSnapshot>();
      h.nextSnapshot(response.promise);
      const refresh = h.controller.refreshSelectedSession();
      h.socket.emit(secondUserEvent());
      h.socket.emit({ type: "assistant.delta", text: "new", seq: 13 });
      h.socket.emit({ type: "assistant.delta", text: " answer", seq: 14 });
      response.resolve(snapshot({ page: secondQuestionPage, status: streamingStatus, seq: 13, partial: partial("new") }));
      await refresh;
      runPendingAnimationFrames();
      expect(h.state().messages).toEqual(twoTurns);
    } finally {
      h.controller.dispose();
    }
  });

  it("restores messages missed during a disconnect while replaying the continuing response", async () => {
    const h = harness();
    try {
      await h.controller.selectSession(oldSession, { updateUrl: false });
      const response = deferred<SessionTranscriptSnapshot>();
      h.nextSnapshot(response.promise);
      h.socket.reconnect();
      // Same-turn requests share the reconnect refresh, exposing its completion.
      const refresh = h.controller.refreshSelectedSession();
      h.socket.emit({ type: "assistant.delta", text: " answer", seq: 14 });
      response.resolve(snapshot({ page: secondQuestionPage, status: streamingStatus, seq: 13, partial: partial("new") }));
      await refresh;
      runPendingAnimationFrames();
      expect(h.transcriptSnapshot).toHaveBeenCalledTimes(2);
      expect(h.state().messages).toEqual(twoTurns);
    } finally {
      h.controller.dispose();
    }
  });

  it("resets the event watermark after a daemon restart even when history is unchanged", async () => {
    const h = harness();
    try {
      await h.controller.selectSession(oldSession, { updateUrl: false });
      h.nextSnapshot(Promise.resolve(snapshot({ seq: 1 })));
      h.socket.reconnect();
      const refresh = h.controller.refreshSelectedSession();
      h.socket.emit(secondUserEvent(2));
      h.socket.emit({ type: "assistant.delta", text: "new answer", seq: 3 });
      await refresh;
      runPendingAnimationFrames();
      expect(h.state().messages).toEqual(twoTurns);
    } finally {
      h.controller.dispose();
    }
  });

  it("keeps thinking levels from the latest model read when two reads finish out of order", async () => {
    const first = deferred<{ levels: string[] }>();
    const levels = vi.fn<typeof defaultApi.thinkingLevels>().mockResolvedValue({ levels: [] });
    const h = harness({ thinkingLevels: levels });
    try {
      await h.controller.selectSession(oldSession, { updateUrl: false });
      levels.mockImplementationOnce(() => first.promise).mockResolvedValueOnce({ levels: ["off", "high"] });
      const stale = h.controller.refreshAvailableThinkingLevels();
      await h.controller.refreshAvailableThinkingLevels();
      first.resolve({ levels: ["off"] });
      await stale;
      expect(h.state().availableThinkingLevels).toEqual(["off", "high"]);
    } finally { h.controller.dispose(); }
  });

  it("does not let an older queued status undo a model or thinking-level response", async () => {
    const model = { provider: "provider", id: "new" };
    const selected = { ...status(oldSession.id), model, thinkingLevel: "low" };
    const h = harness({
      setModel: () => Promise.resolve(selected),
      setThinkingLevel: () => Promise.resolve({ ...selected, thinkingLevel: "high" }),
    });
    try {
      await h.controller.selectSession(oldSession, { updateUrl: false });
      h.socket.emit({ type: "status.update", status: status(oldSession.id) });
      await h.controller.setModel(model.provider, model.id);
      runPendingAnimationFrames();
      expect(h.state().status?.model).toEqual(model);
      h.controller.applyGlobalEvent({ type: "status.update", status: selected });
      await h.controller.setThinkingLevel("high");
      runPendingAnimationFrames();
      expect(h.state().status?.thinkingLevel).toBe("high");
      expect(h.state().sessionStatuses[oldSession.id]?.thinkingLevel).toBe("high");
    } finally {
      h.controller.dispose();
    }
  });

  it("preserves a replacement status queued while a model change is in flight", async () => {
    const response = deferred<SessionStatus>();
    const h = harness({ setModel: () => response.promise });
    try {
      await h.controller.selectSession(oldSession, { updateUrl: false });
      h.socket.emit({ type: "status.update", status: status(oldSession.id) });
      const changing = h.controller.setModel("provider", "first");
      const latest = { ...status(oldSession.id), model: { provider: "provider", id: "second" } };
      h.socket.emit({ type: "status.update", status: latest });
      response.resolve({ ...status(oldSession.id), model: { provider: "provider", id: "first" } });
      await changing;
      runPendingAnimationFrames();
      expect(h.state().status?.model).toEqual(latest.model);
      expect(h.state().sessionStatuses[oldSession.id]?.model).toEqual(latest.model);
    } finally {
      h.controller.dispose();
    }
  });

  it.each([1, 3])("orders the model response at revision 2 against an already flushed status at %i", async (seq) => {
    const response = deferred<SessionStatus>();
    const h = harness({ setModel: () => response.promise });
    const modelStatus = (revision: number) => ({
      ...status(oldSession.id), model: { provider: "provider", id: String(revision) }, statusRevision: { source: "daemon", seq: revision },
    });
    try {
      await h.controller.selectSession(oldSession, { updateUrl: false });
      const changing = h.controller.setModel("provider", "2");
      h.controller.applyGlobalEvent({ type: "status.update", status: modelStatus(seq) });
      runPendingAnimationFrames();
      response.resolve(modelStatus(2));
      await changing;
      expect(h.state().status?.model?.id).toBe(String(Math.max(seq, 2)));
      h.socket.emit({ type: "status.update", status: modelStatus(1) });
      runPendingAnimationFrames();
      expect(h.state().sessionStatuses[oldSession.id]?.model).toEqual(modelStatus(Math.max(seq, 2)).model);
    } finally { h.controller.dispose(); }
  });

  it("keeps live display replacements and clears independent of direct and queued statuses", async () => {
    const h = harness({ setModel: () => Promise.resolve(status(oldSession.id)) });
    try {
      await h.controller.selectSession(oldSession, { updateUrl: false });
      h.socket.emit({ type: "extension.display", entries: [task] });
      await h.controller.setModel("provider", "model");
      h.controller.applyGlobalEvent({ type: "status.update", status: streamingStatus });
      runPendingAnimationFrames();
      expect(h.state().extensionDisplay).toEqual([task]);
      expect(h.state().status?.isStreaming).toBe(true);

      h.socket.emit({ type: "status.update", status: status(oldSession.id) });
      h.socket.emit({ type: "extension.display", entries: [] });
      runPendingAnimationFrames();
      expect(h.state().extensionDisplay).toEqual([]);
    } finally {
      h.controller.dispose();
    }
  });

  it("loads history without exposing HTTP display text before a matching socket join", async () => {
    const h = harness();
    try {
      h.nextSnapshot(Promise.resolve(snapshot({ streamSource: "enabled", extensionDisplay: [task] })));
      await h.controller.selectSession(oldSession, { updateUrl: false });
      expect(h.state().messages).toEqual(twoTurns.slice(0, 2));
      expect(h.state().extensionDisplay).toEqual([]);
      h.socket.emit({ type: "session.join", streamSource: "enabled", seq: 10, extensionDisplay: [task] });
      expect(h.state().extensionDisplay).toEqual([task]);
      h.socket.reconnect();
      await h.controller.refreshSelectedSession();
      expect(h.state().extensionDisplay).toEqual([]);
      h.nextSnapshot(Promise.resolve(snapshot({ streamSource: "disabled", seq: 1 })));
      h.socket.emit({ type: "session.join", streamSource: "disabled", seq: 1 });
      await h.controller.refreshSelectedSession();
      expect(h.state().extensionDisplay).toEqual([]);
    } finally { h.controller.dispose(); }
  });

  it("reconciles display frames against each snapshot even when the transcript is unchanged", async () => {
    const h = harness();
    try {
      h.nextSnapshot(Promise.resolve(snapshot({ streamSource: "daemon", extensionDisplay: [task] })));
      const selecting = h.controller.selectSession(oldSession, { updateUrl: false });
      h.socket.emit({ type: "session.join", streamSource: "daemon", seq: 9 });
      await selecting;
      expect(h.state().extensionDisplay).toEqual([task]);

      h.nextSnapshot(Promise.resolve(snapshot({ streamSource: "daemon", seq: 12 })));
      const clearing = h.controller.refreshSelectedSession();
      h.socket.emit({ type: "extension.display", entries: [task], seq: 11 });
      await clearing;
      expect(h.state().extensionDisplay).toEqual([]);

      h.nextSnapshot(Promise.resolve(snapshot({ streamSource: "daemon", seq: 13, extensionDisplay: [task] })));
      const refreshing = h.controller.refreshSelectedSession();
      const latest = { ...task, text: "checking" };
      h.socket.emit({ type: "extension.display", entries: [latest], seq: 14 });
      await refreshing;
      h.socket.emit({ type: "extension.display", entries: [], seq: 13 });
      expect(h.state().extensionDisplay).toEqual([latest]);
    } finally {
      h.controller.dispose();
    }
  });

  it("keeps the accepted disk count alongside a newer runtime status", async () => {
    const h = harness();
    try {
      await h.controller.selectSession(oldSession, { updateUrl: false });
      const delayed = deferred<SessionTranscriptSnapshot>();
      h.nextSnapshot(delayed.promise);
      const refresh = h.controller.refreshSelectedSession();
      const runtime = { ...status(oldSession.id), thinkingLevel: "high", messageCount: 0, statusRevision: { source: "daemon", seq: 12 } };
      h.controller.applySessionStatus(runtime);
      // A hidden custom completion has no transcript entry or count change.
      h.socket.emit({ type: "message.end", seq: 11 });
      h.socket.emit({ type: "status.update", status: runtime, seq: 12 });
      delayed.resolve(snapshot({
        streamSource: "daemon", seq: 10, page: secondQuestionPage,
        status: { ...status(oldSession.id), thinkingLevel: "low", messageCount: 3, statusRevision: { source: "daemon", seq: 10 } },
      }));
      await refresh;
      runPendingAnimationFrames();
      expect(h.state().status).toMatchObject({ thinkingLevel: "high", messageCount: 3 });
      expect(h.state().selectedSession?.messageCount).toBe(3);
      expect(h.state().sessions.find((session) => session.id === oldSession.id)?.messageCount).toBe(3);
    } finally { h.controller.dispose(); }
  });

  it("keeps a snapshot count when a duplicate global status arrives after deselection", async () => {
    const h = harness();
    try {
      const runtime = { ...status(oldSession.id), messageCount: 0, statusRevision: { source: "daemon", seq: 10 } };
      h.nextSnapshot(Promise.resolve(snapshot({ streamSource: "daemon", status: { ...runtime, messageCount: 2 } })));
      await h.controller.selectSession(oldSession, { updateUrl: false });
      h.controller.deselectSession({ updateUrl: false });
      h.controller.applyGlobalEvent({ type: "status.update", status: runtime });
      runPendingAnimationFrames();
      expect(h.state().sessionStatuses[oldSession.id]?.messageCount).toBe(2);
      expect(h.state().sessions.find((row) => row.id === oldSession.id)?.messageCount).toBe(2);
    } finally { h.controller.dispose(); }
  });

  it.each(["queued", "painted", "delayed socket"])("retains a live append's count across an older snapshot (%s)", async (order) => {
    const h = harness();
    try {
      await h.controller.selectSession(oldSession, { updateUrl: false });
      const delayed = deferred<SessionTranscriptSnapshot>();
      h.nextSnapshot(delayed.promise);
      const refresh = h.controller.refreshSelectedSession();
      const latest = { ...status(oldSession.id), messageCount: 3, statusRevision: { source: "daemon", seq: 12 } };
      const deliver = () => {
        h.socket.emit(secondUserEvent(11));
        h.socket.emit({ type: "status.update", status: latest, seq: 12 });
      };
      h.controller.applyGlobalEvent({ type: "status.update", status: latest });
      if (order !== "queued") runPendingAnimationFrames();
      if (order !== "delayed socket") deliver();
      delayed.resolve(snapshot({
        streamSource: "daemon", seq: 10,
        status: { ...status(oldSession.id), messageCount: 2, statusRevision: { source: "daemon", seq: 10 } },
      }));
      await refresh;
      if (order === "delayed socket") deliver();
      runPendingAnimationFrames();
      expect(h.state().messages).toEqual(twoTurns.slice(0, 3));
      expect(h.state().status?.messageCount).toBe(3);
      expect(h.state().selectedSession?.messageCount).toBe(3);
      expect(h.state().sessions.find((row) => row.id === oldSession.id)?.messageCount).toBe(3);
    } finally { h.controller.dispose(); }
  });

  it.each([true, false])("keeps a newer join display when delayed HTTP history arrives (clear: %s)", async (clear) => {
    const h = harness();
    try {
      const delayed = deferred<SessionTranscriptSnapshot>();
      h.nextSnapshot(delayed.promise);
      const selecting = h.controller.selectSession(oldSession, { updateUrl: false });
      const joined = clear ? [] : [task];
      h.socket.emit({ type: "session.join", streamSource: "daemon", seq: 12, extensionDisplay: joined });
      delayed.resolve(snapshot({ streamSource: "daemon", seq: 11, extensionDisplay: clear ? [task] : [] }));
      await selecting;
      expect(h.state().messages).toEqual(twoTurns.slice(0, 2));
      expect(h.state().extensionDisplay).toEqual(joined);
    } finally { h.controller.dispose(); }
  });

  it("retries a foreign snapshot and replays only transcript frames newer than the joined daemon's snapshot", async () => {
    const h = harness();
    try {
      const old = snapshot({ seq: 90, streamSource: "old", extensionDisplay: [task] });
      h.nextSnapshot(Promise.resolve(old));
      await h.controller.selectSession(oldSession, { updateUrl: false });
      const response = deferred<SessionTranscriptSnapshot>();
      h.transcriptSnapshot.mockImplementationOnce(() => response.promise);
      h.nextSnapshot(Promise.resolve(snapshot({ streamSource: "disabled", seq: 1, page: secondQuestionPage })));
      const refresh = h.controller.refreshSelectedSession();
      h.socket.emit({ type: "session.join", streamSource: "disabled", seq: 0 });
      h.socket.emit(secondUserEvent(1));
      h.socket.emit({ type: "assistant.delta", text: "new answer", seq: 2 });
      response.resolve(old);
      await refresh;
      runPendingAnimationFrames();
      expect(h.state().extensionDisplay).toEqual([]);
      expect(h.state().messages).toEqual(twoTurns);
    } finally {
      h.controller.dispose();
    }
  });

  it("uses the replacement subscription's retry watermark before a trailing refresh", async () => {
    const h = harness();
    const trailing = deferred<SessionTranscriptSnapshot>();
    const replacement = snapshot({ seq: 2, streamSource: "new" });
    try {
      const old = snapshot({ seq: 90, streamSource: "old" });
      h.nextSnapshot(Promise.resolve(old));
      await h.controller.selectSession(oldSession, { updateUrl: false });
      const previous = deferred<SessionTranscriptSnapshot>();
      const started = deferred<undefined>();
      h.transcriptSnapshot.mockImplementationOnce(() => previous.promise).mockResolvedValueOnce(replacement)
        .mockImplementationOnce(() => { started.resolve(undefined); return trailing.promise; });
      const refresh = h.controller.refreshSelectedSession();
      await Promise.resolve();
      h.socket.reconnect();
      h.socket.emit({ type: "session.join", streamSource: "new", seq: 0 });
      h.socket.emit({ type: "extension.display", entries: [task], seq: 1 });
      previous.resolve(old);
      await started.promise;
      expect(h.state().extensionDisplay).toEqual([]);
      trailing.resolve(replacement);
      await refresh;
    } finally {
      trailing.resolve(replacement);
      h.controller.dispose();
    }
  });

  it("discards the previous socket's buffered output before the first snapshot", async () => {
    const h = harness();
    try {
      const read = deferred<SessionTranscriptSnapshot>();
      h.nextSnapshot(read.promise);
      const selecting = h.controller.selectSession(oldSession, { updateUrl: false });
      h.socket.emit({ type: "session.join", streamSource: "old", seq: 0 });
      h.socket.emit({ type: "message.append", message: { role: "user", content: "retired" }, seq: 50 });
      h.socket.reconnect();
      h.socket.emit({ type: "session.join", streamSource: "new", seq: 0 });
      h.socket.emit(secondUserEvent(11));
      h.socket.emit({ type: "assistant.delta", text: "new answer", seq: 12 });
      read.resolve(snapshot({ streamSource: "new", seq: 10 }));
      await selecting;
      runPendingAnimationFrames();
      expect(h.state().messages).toEqual(twoTurns);
    } finally {
      h.controller.dispose();
    }
  });

  it("orders display frames only against snapshots from the subscribed daemon", async () => {
    const h = harness();
    try {
      const old = snapshot({ seq: 90, streamSource: "old", extensionDisplay: [task] });
      h.nextSnapshot(Promise.resolve(old));
      await h.controller.selectSession(oldSession, { updateUrl: false });
      h.socket.emit({ type: "session.join", streamSource: "new", seq: 0 });
      expect(h.state().extensionDisplay).toEqual([]);

      h.nextSnapshot(Promise.resolve(old));
      await h.controller.refreshSelectedSession();
      expect(h.state().extensionDisplay).toEqual([]);
      const current = { ...task, text: "replacement" };
      h.socket.emit({ type: "extension.display", entries: [current], seq: 1 });
      expect(h.state().extensionDisplay).toEqual([current]);

      h.nextSnapshot(Promise.resolve(snapshot({ seq: 3, streamSource: "new" })));
      const refresh = h.controller.refreshSelectedSession();
      h.socket.emit({ type: "extension.display", entries: [current], seq: 2 });
      await refresh;
      expect(h.state().extensionDisplay).toEqual([]);
    } finally {
      h.controller.dispose();
    }
  });

  it.each(["open", "reconnect"] as const)("accepts restarted display sequences when socket %s catch-up fails during a refresh", async (open) => {
    const h = harness();
    try {
      h.nextSnapshot(Promise.resolve(snapshot({ extensionDisplay: [task] })));
      await h.controller.selectSession(oldSession, { updateUrl: false });
      const previous = deferred<SessionTranscriptSnapshot>();
      const catchUp = deferred<SessionTranscriptSnapshot>();
      const started = deferred<undefined>();
      h.transcriptSnapshot.mockImplementationOnce(() => previous.promise).mockImplementationOnce(() => {
        started.resolve(undefined);
        return catchUp.promise;
      });
      const refresh = h.controller.refreshSelectedSession();
      await Promise.resolve();
      if (open === "reconnect") h.socket.emit({ type: "extension.display", entries: [task], seq: 12 });
      h.socket[open]();
      previous.resolve(snapshot({ seq: 11, extensionDisplay: [task] }));
      await started.promise;
      expect(h.state().extensionDisplay).toEqual([]);
      const current = { ...task, text: "restarted" };
      h.socket.emit({ type: "extension.display", entries: [current], seq: 1 });
      catchUp.reject(new Error("catch-up failed"));
      await refresh;
      expect(h.state().extensionDisplay).toEqual([current]);
      h.socket.emit({ type: "extension.display", entries: [], seq: 2 });
      expect(h.state().extensionDisplay).toEqual([]);
    } finally {
      h.controller.dispose();
    }
  });

  it("replays buffered events after a failed refresh and keeps the socket live", async () => {
    const h = harness();
    try {
      await h.controller.selectSession(oldSession, { updateUrl: false });
      const response = deferred<SessionTranscriptSnapshot>();
      h.nextSnapshot(response.promise);
      const refresh = h.controller.refreshSelectedSession();
      h.socket.emit(secondUserEvent());
      h.socket.emit({ type: "assistant.delta", text: "new", seq: 13 });
      response.reject(new Error("snapshot unavailable"));
      await refresh;
      h.socket.emit({ type: "assistant.delta", text: " answer", seq: 14 });
      runPendingAnimationFrames();
      expect(h.state().messages).toEqual(twoTurns);
      expect(Object.values(h.state().browserErrors).map((error) => error.message)).toContain("Error: snapshot unavailable");

      h.nextSnapshot(Promise.resolve(snapshot({ page: secondQuestionPage, status: streamingStatus, seq: 14, partial: partial("new answer") })));
      await h.controller.refreshSelectedSession();
      expect(h.state().messages).toEqual(twoTurns);
    } finally {
      h.controller.dispose();
    }
  });

  it.each([false, true])("preserves dialog outcomes captured before the snapshot (opened during refresh: %s)", async (openedDuringRefresh) => {
    const h = harness();
    const dialog: PendingExtensionDialog = { dialogId: "dialog-1", kind: "confirm", title: "Continue?", askedAt: "2026-07-20T00:00:00.000Z", runScoped: true };
    try {
      h.nextSnapshot(Promise.resolve(snapshot({ status: { ...status(oldSession.id), pendingDialogs: openedDuringRefresh ? [] : [dialog] } })));
      await h.controller.selectSession(oldSession, { updateUrl: false });
      const response = deferred<SessionTranscriptSnapshot>();
      h.nextSnapshot(response.promise);
      const refresh = h.controller.refreshSelectedSession();
      if (openedDuringRefresh) h.socket.emit({ type: "dialog.opened", dialog, seq: 11 });
      h.socket.emit({ type: "dialog.closed", dialogId: dialog.dialogId, reason: "answered", answer: true, seq: 12 });
      // The global channel can remove the open card before the response arrives.
      h.controller.applyGlobalEvent({ type: "status.update", status: status(oldSession.id) });
      runPendingAnimationFrames();
      response.resolve(snapshot({ seq: 13, status: streamingStatus }));
      await refresh;
      expect(h.state().pendingDialogs).toEqual([]);
      expect(h.state().closedDialogs).toEqual([{ dialog, reason: "answered", answer: true }]);
    } finally {
      h.controller.dispose();
    }
  });

  it("preserves event-only errors and names that are not represented by a snapshot", async () => {
    const h = harness();
    try {
      await h.controller.selectSession(oldSession, { updateUrl: false });
      const response = deferred<SessionTranscriptSnapshot>();
      h.nextSnapshot(response.promise);
      const refresh = h.controller.refreshSelectedSession();
      h.socket.emit({ type: "session.error", message: "prompt failed", seq: 11 });
      h.socket.emit({ type: "session.name", sessionId: oldSession.id, name: "New name", seq: 12 });
      response.resolve(snapshot({ status: streamingStatus, seq: 13 }));
      await refresh;
      expect(h.state().messages.at(-1)).toEqual({ role: "system", parts: [{ type: "text", text: "prompt failed" }] });
      expect(h.state().selectedSession?.name).toBe("New name");
    } finally {
      h.controller.dispose();
    }
  });

  it("does not replay a retired refresh's events into a newly selected session", async () => {
    const h = harness();
    try {
      await h.controller.selectSession(oldSession, { updateUrl: false });
      h.socket.emit({ type: "extension.display", entries: [task], seq: 11 });
      const response = deferred<SessionTranscriptSnapshot>();
      h.nextSnapshot(response.promise);
      const refresh = h.controller.refreshSelectedSession();
      await Promise.resolve();
      h.socket.emit(secondUserEvent());
      h.socket.emit({ type: "extension.display", entries: [task], seq: 13 });
      h.nextSnapshot(Promise.resolve(snapshot({ page: { messages: [{ role: "user", content: "replacement" }], start: 0, total: 1 }, status: status(replacementSession.id) })));
      const switching = h.controller.selectSession(replacementSession, { updateUrl: false });
      expect(h.state().extensionDisplay).toEqual([]);
      await switching;
      response.resolve(snapshot({ extensionDisplay: [task] }));
      await refresh;
      runPendingAnimationFrames();
      expect(h.state().selectedSession?.id).toBe(replacementSession.id);
      expect(h.state().extensionDisplay).toEqual([]);
      expect(h.state().messages).toEqual([{ role: "user", parts: [{ type: "text", text: "replacement" }] }]);
    } finally {
      h.controller.dispose();
    }
  });

  it.each([false, true])("does not duplicate live text already received before refreshing (painted: %s)", async (painted) => {
    const h = harness();
    try {
      await h.controller.selectSession(oldSession, { updateUrl: false });
      h.socket.emit(secondUserEvent());
      h.socket.emit({ type: "assistant.delta", text: "new", seq: 13 });
      if (painted) runPendingAnimationFrames();
      h.nextSnapshot(Promise.resolve(snapshot({ page: secondQuestionPage, status: streamingStatus, seq: 13, partial: partial("new") })));
      await h.controller.refreshSelectedSession();
      h.socket.emit({ type: "assistant.delta", text: " answer", seq: 14 });
      runPendingAnimationFrames();
      expect(h.state().messages).toEqual(twoTurns);
    } finally {
      h.controller.dispose();
    }
  });
});

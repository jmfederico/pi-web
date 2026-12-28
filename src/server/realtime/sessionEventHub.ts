import type { GlobalSessionEvent, RealtimeEvent, SessionNotificationSummaryEvent, SessionUiEvent } from "../../shared/apiTypes.js";
import { projectBrowserSessionEvent } from "../browserMessageProjection.js";
import { SESSION_MEDIA_MODE } from "../../shared/sessionMedia.js";
import { SessionMediaIndex, type SessionMediaScope } from "../sessions/sessionMediaIndex.js";

export interface RealtimeSocket {
  readonly OPEN: number;
  readyState: number;
  send(payload: string): void;
  terminate(): void;
  on(event: "close", listener: () => void): unknown;
}

export class SessionEventHub {
  private readonly socketsBySession = new Map<string, { inline: Set<RealtimeSocket>; reference: Set<RealtimeSocket> }>();
  private readonly globalSockets = new Set<RealtimeSocket>();
  private readonly sequences = new Map<string, { seq: number; transcriptRevision: number }>();
  private globalJoinFrame: (() => RealtimeEvent) | undefined;
  private sessionJoinFrame: ((sessionId: string) => SessionUiEvent) | undefined;

  /** The service and routes use this same owned index; service disposal clears it. */
  constructor(readonly mediaIndex = new SessionMediaIndex()) {}

  add(sessionId: string, socket: RealtimeSocket, mediaMode?: typeof SESSION_MEDIA_MODE): void {
    let subscribers = this.socketsBySession.get(sessionId);
    if (!subscribers) {
      subscribers = { inline: new Set(), reference: new Set() };
      this.socketsBySession.set(sessionId, subscribers);
    }
    const sockets = mediaMode === SESSION_MEDIA_MODE ? subscribers.reference : subscribers.inline;
    sockets.add(socket);
    socket.on("close", () => {
      sockets.delete(socket);
      if (subscribers.inline.size === 0 && subscribers.reference.size === 0) this.socketsBySession.delete(sessionId);
    });
    // HTTP catch-up can finish before a proxy subscribes upstream. Seed only
    // this socket, at the existing watermark, without publishing a new event.
    const frame = this.sessionJoinFrame?.(sessionId);
    if (frame !== undefined) {
      this.sendToSocket(sockets, socket, JSON.stringify({ ...projectBrowserSessionEvent(frame), seq: this.currentSeq(sessionId) }));
    }
  }

  setSessionJoinFrame(frame: ((sessionId: string) => SessionUiEvent) | undefined): void {
    this.sessionJoinFrame = frame;
  }

  /**
   * Frame sent to each global subscriber the moment it joins, before any live
   * event. It closes the join race for state the browser would otherwise only
   * fetch over HTTP: with two proxy hops in federation, that fetch can resolve
   * before the upstream subscription exists and then be clobbered by a stale
   * value.
   */
  setGlobalJoinFrame(frame: () => RealtimeEvent): void {
    this.globalJoinFrame = frame;
  }

  addGlobal(socket: RealtimeSocket): void {
    this.globalSockets.add(socket);
    socket.on("close", () => this.globalSockets.delete(socket));
    const joinFrame = this.globalJoinFrame?.();
    if (joinFrame !== undefined) this.sendToSocket(this.globalSockets, socket, JSON.stringify(joinFrame));
  }

  hasSessionSubscribers(sessionId: string): boolean {
    const subscribers = this.socketsBySession.get(sessionId);
    if (subscribers === undefined) return false;
    for (const sockets of [subscribers.inline, subscribers.reference]) {
      for (const socket of sockets) if (socket.readyState === socket.OPEN) return true;
    }
    return false;
  }

  publish(sessionId: string, event: SessionUiEvent, mediaScope?: SessionMediaScope): void {
    let sequence = this.sequences.get(sessionId);
    if (!sequence) {
      sequence = { seq: 0, transcriptRevision: 0 };
      this.sequences.set(sessionId, sequence);
    }
    const seq = ++sequence.seq;
    // Display-only frames advance replay ordering but cannot invalidate a
    // concurrent idle transcript read. Keep the conservative guard otherwise.
    if (event.type !== "extension.display") sequence.transcriptRevision = seq;
    // Index even without subscribers: live tool output may not be persisted yet
    // when the browser joins or requests a previously published media id.
    const referenceEvent = projectBrowserSessionEvent(event, (image) => this.mediaIndex.reference(mediaScope, image));
    const sockets = this.socketsBySession.get(sessionId);
    if (sockets !== undefined && sockets.inline.size > 0) this.sendToSockets(sockets.inline, JSON.stringify({ ...projectBrowserSessionEvent(event), seq }));
    if (sockets !== undefined && sockets.reference.size > 0) this.sendToSockets(sockets.reference, JSON.stringify({ ...referenceEvent, seq }));
  }

  /**
   * Last per-session sequence number stamped by {@link publish} (0 before any
   * event). Callers building a join-time stream snapshot read this as the
   * watermark: buffered live events with `seq <= currentSeq` are already
   * reflected in the snapshot's partial and must be dropped by the client.
   */
  currentSeq(sessionId: string): number {
    return this.sequences.get(sessionId)?.seq ?? 0;
  }

  transcriptRevision(sessionId: string): number {
    return this.sequences.get(sessionId)?.transcriptRevision ?? 0;
  }

  publishGlobal(event: GlobalSessionEvent): void {
    this.publishRealtime(event);
  }

  publishNotificationSummary(event: SessionNotificationSummaryEvent): void {
    const payload = JSON.stringify(event);
    this.sendToSockets(this.globalSockets, payload);
  }

  publishRealtime(event: RealtimeEvent): void {
    const payload = JSON.stringify(event);
    this.sendToSockets(this.globalSockets, payload);
  }

  private sendToSockets(sockets: Set<RealtimeSocket> | undefined, payload: string): void {
    if (sockets === undefined) return;
    for (const socket of sockets) this.sendToSocket(sockets, socket, payload);
  }

  private sendToSocket(sockets: Set<RealtimeSocket>, socket: RealtimeSocket, payload: string): void {
    if (socket.readyState !== socket.OPEN) return;
    try {
      socket.send(payload);
    } catch {
      sockets.delete(socket);
      try {
        socket.terminate();
      } catch {
        // Removal is authoritative; cleanup failure must not block healthy sockets.
      }
    }
  }
}

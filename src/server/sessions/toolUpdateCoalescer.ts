/**
 * Coalescing for streamed tool output.
 *
 * The SDK's tool contract is state-based: `onUpdate` receives the tool's
 * whole output so far, not the difference since the last call
 * (earendil-works/pi `packages/agent/src/types.ts:463`,
 * `AgentToolUpdateCallback`). The bash tool fills it from a snapshot of
 * everything printed so far (`packages/coding-agent/src/core/tools/bash.ts`,
 * `emitOutputUpdate`), so publishing every update re-sends the output on a
 * growing schedule.
 *
 * A browser replaces the output wholesale, so an intermediate update carries
 * nothing the latest one does not. Publish the first output immediately, so
 * the tool starts rendering promptly, then hold later updates and publish the
 * latest one per window.
 */

/** How long updates are held before the latest one is published. */
export const DEFAULT_TOOL_UPDATE_COALESCE_MS = 500;

export interface ToolUpdateCoalescerOptions {
  /** Window during which later updates are held. Zero publishes every update. */
  readonly intervalMs?: number;
  readonly now?: () => number;
}

interface StreamState {
  /** The latest update waiting for the window to close. */
  held: (() => void) | undefined;
  /** Whether the held update carries output. */
  heldCarriesOutput: boolean;
  /** Timer that closes the current window, while one is open. */
  timer: ReturnType<typeof setTimeout> | undefined;
  /** When an update carrying output was published, or undefined when none was. */
  publishedAt: number | undefined;
}

/**
 * Holds streamed updates per tool call and publishes the latest one per
 * window.
 *
 * The coalescer owns the held update and its timer for each tool call of
 * each session. Callers {@link discard} a tool call when it ends,
 * {@link discardSession} when a session's runtime is torn down, and
 * {@link dispose} the coalescer when the owner shuts down.
 */
export class ToolUpdateCoalescer {
  private readonly streams = new Map<string, Map<string, StreamState>>();
  private readonly intervalMs: number;
  private readonly now: () => number;

  constructor(options: ToolUpdateCoalescerOptions = {}) {
    this.intervalMs = options.intervalMs ?? DEFAULT_TOOL_UPDATE_COALESCE_MS;
    this.now = options.now ?? Date.now;
  }

  /**
   * Submit an update for a tool call.
   *
   * `hasOutput` says whether the update carries output. It is a callback
   * because it is only needed while the tool call is still waiting for its
   * first output, and deciding it can cost as much as the update itself.
   *
   * The first update that carries output is published immediately, so the
   * browser shows the tool's output as soon as there is any; a tool that
   * opens with an empty update does not spend its first window on nothing.
   * Later updates are held, and the producer runs only when an update is
   * published, so a held update costs no conversion either.
   */
  submit(sessionId: string, toolCallId: string, produce: () => void, hasOutput: () => boolean): void {
    if (this.intervalMs <= 0) {
      produce();
      return;
    }
    const state = this.stateFor(sessionId, toolCallId);
    if (state.publishedAt === undefined) {
      // Nothing carrying output has been published for this tool call yet.
      if (hasOutput()) {
        this.publish(sessionId, toolCallId, produce);
        return;
      }
      this.hold(sessionId, toolCallId, produce, false);
      return;
    }
    if (this.now() - state.publishedAt >= this.intervalMs) {
      // The window elapsed but its timer has not run yet, which happens when
      // the event loop was busy. Publish now rather than wait.
      this.publish(sessionId, toolCallId, produce);
      return;
    }
    // Inside the window: hold the latest update. Only the latest matters,
    // because the consumer replaces the output wholesale.
    this.hold(sessionId, toolCallId, produce, true);
  }

  /**
   * Drop a held update without publishing it. The completion event carries
   * the complete result, so a held update is redundant once the tool ends.
   */
  discard(sessionId: string, toolCallId: string): void {
    const state = this.state(sessionId, toolCallId);
    if (state === undefined) return;
    if (state.timer !== undefined) clearTimeout(state.timer);
    this.streams.get(sessionId)?.delete(toolCallId);
    if (this.streams.get(sessionId)?.size === 0) this.streams.delete(sessionId);
  }

  /**
   * Drop every held update of a session.
   *
   * A session that is closed or stopped never reports its tool calls
   * completing, so a held update would otherwise be published after the
   * session's runtime is gone.
   */
  discardSession(sessionId: string): void {
    const streams = this.streams.get(sessionId);
    if (streams === undefined) return;
    for (const state of streams.values()) {
      if (state.timer !== undefined) clearTimeout(state.timer);
    }
    this.streams.delete(sessionId);
  }

  /** Publish a held update immediately, if any. */
  publishHeld(sessionId: string, toolCallId: string): void {
    const state = this.state(sessionId, toolCallId);
    if (state === undefined) return;
    const held = state.held;
    if (held !== undefined) {
      state.held = undefined;
      this.publish(sessionId, toolCallId, held, state.heldCarriesOutput);
    }
  }

  /** Drop every held update without publishing any of them. */
  dispose(): void {
    for (const streams of this.streams.values()) {
      for (const state of streams.values()) {
        if (state.timer !== undefined) clearTimeout(state.timer);
      }
    }
    this.streams.clear();
  }

  /** The number of tool calls with a held update. Exposed for diagnostics. */
  get heldCount(): number {
    let count = 0;
    for (const streams of this.streams.values()) {
      for (const state of streams.values()) {
        if (state.held !== undefined) count += 1;
      }
    }
    return count;
  }

  private state(sessionId: string, toolCallId: string): StreamState | undefined {
    return this.streams.get(sessionId)?.get(toolCallId);
  }

  /**
   * The state of a tool call, created if it is new.
   *
   * The session's other tool calls are kept: one call's update must not
   * disturb another's pending update or timer.
   */
  private stateFor(sessionId: string, toolCallId: string): StreamState {
    const existing = this.state(sessionId, toolCallId);
    if (existing !== undefined) return existing;
    const calls = this.streams.get(sessionId) ?? new Map<string, StreamState>();
    this.streams.set(sessionId, calls);
    const created: StreamState = { held: undefined, heldCarriesOutput: false, timer: undefined, publishedAt: undefined };
    calls.set(toolCallId, created);
    return created;
  }

  /** Hold the latest update and make sure a window is open to publish it. */
  private hold(sessionId: string, toolCallId: string, produce: () => void, carriesOutput: boolean): void {
    const state = this.state(sessionId, toolCallId);
    if (state === undefined) return;
    state.held = produce;
    state.heldCarriesOutput = carriesOutput;
    if (state.timer !== undefined) return;
    const timer = setTimeout(() => { this.closeWindow(sessionId, toolCallId); }, this.intervalMs);
    timer.unref();
    state.timer = timer;
  }

  private publish(sessionId: string, toolCallId: string, produce: () => void, carriesOutput = true): void {
    produce();
    const state = this.state(sessionId, toolCallId);
    if (state === undefined) return;
    state.held = undefined;
    // The window this update closes is over, so its timer must not publish
    // the next update early.
    if (state.timer !== undefined) clearTimeout(state.timer);
    state.timer = undefined;
    // An update without output does not count as published: the tool call is
    // still waiting for its first output, which goes out as soon as it
    // arrives rather than after another window.
    if (!carriesOutput) return;
    state.publishedAt = this.now();
  }

  /**
   * Close a window. A held update is published and opens the next window; a
   * window with nothing held closes for good, so an idle stream leaves no
   * timer behind.
   */
  private closeWindow(sessionId: string, toolCallId: string): void {
    const state = this.state(sessionId, toolCallId);
    if (state === undefined) return;
    const held = state.held;
    const carriesOutput = state.heldCarriesOutput;
    state.timer = undefined;
    if (held === undefined) return;
    state.held = undefined;
    // The window closed on an update that may carry no output at all, which
    // must not make the tool call wait another window for its first output.
    this.publish(sessionId, toolCallId, held, carriesOutput);
  }
}

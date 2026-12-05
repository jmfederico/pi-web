import { describe, expect, it, vi } from "vitest";
import { ToolUpdateCoalescer } from "./toolUpdateCoalescer.js";

describe("ToolUpdateCoalescer", () => {
  it("publishes the first update that carries output immediately", () => {
    vi.useFakeTimers();
    try {
      const coalescer = new ToolUpdateCoalescer({ intervalMs: 500 });
      const empty = vi.fn();
      const output = vi.fn();
      // The built-in Bash tool opens with an empty update, which must not
      // spend the first window on nothing.
      coalescer.submit("session-1", "call-1", empty, () => false);
      expect(empty).not.toHaveBeenCalled();
      coalescer.submit("session-1", "call-1", output, () => true);
      expect(output).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("holds later updates in a window and publishes the latest one", () => {
    vi.useFakeTimers();
    try {
      const coalescer = new ToolUpdateCoalescer({ intervalMs: 500 });
      const first = vi.fn();
      const second = vi.fn();
      const third = vi.fn();
      coalescer.submit("session-1", "call-1", first, () => true);
      coalescer.submit("session-1", "call-1", second, () => true);
      coalescer.submit("session-1", "call-1", third, () => true);
      // Only the first update went out; the window is still open.
      expect(first).toHaveBeenCalledTimes(1);
      expect(second).not.toHaveBeenCalled();
      expect(third).not.toHaveBeenCalled();
      vi.advanceTimersByTime(500);
      // The window closed on the latest update; the superseded one is gone.
      expect(third).toHaveBeenCalledTimes(1);
      expect(second).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps separate windows per tool call and per session", () => {
    vi.useFakeTimers();
    try {
      const coalescer = new ToolUpdateCoalescer({ intervalMs: 500 });
      const first = vi.fn();
      const other = vi.fn();
      const otherSession = vi.fn();
      coalescer.submit("session-1", "call-1", first, () => true);
      coalescer.submit("session-1", "call-2", other, () => true);
      coalescer.submit("session-2", "call-1", otherSession, () => true);
      expect(first).toHaveBeenCalledTimes(1);
      expect(other).toHaveBeenCalledTimes(1);
      expect(otherSession).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("publishes every update when coalescing is disabled", () => {
    vi.useFakeTimers();
    try {
      const coalescer = new ToolUpdateCoalescer({ intervalMs: 0 });
      const publish = vi.fn();
      coalescer.submit("session-1", "call-1", publish, () => true);
      coalescer.submit("session-1", "call-1", publish, () => true);
      expect(publish).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("drops a held update when the tool call ends", () => {
    vi.useFakeTimers();
    try {
      const coalescer = new ToolUpdateCoalescer({ intervalMs: 500 });
      const first = vi.fn();
      const held = vi.fn();
      coalescer.submit("session-1", "call-1", first, () => true);
      coalescer.submit("session-1", "call-1", held, () => true);
      coalescer.discard("session-1", "call-1");
      vi.advanceTimersByTime(500);
      // The completion event carries the complete result, so the held update
      // is redundant and must not be published afterwards.
      expect(held).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("publishes a held update on demand", () => {
    vi.useFakeTimers();
    try {
      const coalescer = new ToolUpdateCoalescer({ intervalMs: 500 });
      const first = vi.fn();
      const held = vi.fn();
      coalescer.submit("session-1", "call-1", first, () => true);
      coalescer.submit("session-1", "call-1", held, () => true);
      coalescer.publishHeld("session-1", "call-1");
      expect(held).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("publishes an update that arrives after the window elapsed", () => {
    vi.useFakeTimers();
    try {
      let now = 0;
      const coalescer = new ToolUpdateCoalescer({ intervalMs: 500, now: () => now });
      const first = vi.fn();
      const late = vi.fn();
      coalescer.submit("session-1", "call-1", first, () => true);
      // The event loop was busy, so the window's timer has not run yet.
      now = 600;
      coalescer.submit("session-1", "call-1", late, () => true);
      expect(late).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("runs a timer only while an update is held", () => {
    vi.useFakeTimers();
    try {
      const coalescer = new ToolUpdateCoalescer({ intervalMs: 500 });
      // An immediate publish needs no timer: the window is tracked by when it
      // happened, and nothing is waiting to be published.
      coalescer.submit("session-1", "call-1", vi.fn(), () => true);
      expect(vi.getTimerCount()).toBe(0);
      // A held update needs one to publish it.
      coalescer.submit("session-1", "call-1", vi.fn(), () => true);
      expect(vi.getTimerCount()).toBe(1);
      vi.advanceTimersByTime(500);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("drops every held update of a session", () => {
    vi.useFakeTimers();
    try {
      const coalescer = new ToolUpdateCoalescer({ intervalMs: 500 });
      const dropped = vi.fn();
      const kept = vi.fn();
      coalescer.submit("session-1", "call-1", vi.fn(), () => true);
      coalescer.submit("session-1", "call-1", dropped, () => true);
      coalescer.submit("session-2", "call-1", vi.fn(), () => true);
      coalescer.submit("session-2", "call-1", kept, () => true);
      coalescer.discardSession("session-1");
      vi.advanceTimersByTime(500);
      // The discarded session's held update is gone; the other session's is
      // unaffected.
      expect(dropped).not.toHaveBeenCalled();
      expect(kept).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("drops every held update when disposed", () => {
    vi.useFakeTimers();
    try {
      const coalescer = new ToolUpdateCoalescer({ intervalMs: 500 });
      const first = vi.fn();
      const held = vi.fn();
      coalescer.submit("session-1", "call-1", first, () => true);
      coalescer.submit("session-1", "call-1", held, () => true);
      coalescer.dispose();
      vi.advanceTimersByTime(500);
      expect(held).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps another tool call's held update when a new tool call starts", () => {
    vi.useFakeTimers();
    try {
      const coalescer = new ToolUpdateCoalescer({ intervalMs: 500 });
      const first = vi.fn();
      const held = vi.fn();
      const other = vi.fn();
      coalescer.submit("session-1", "call-1", first, () => true);
      coalescer.submit("session-1", "call-1", held, () => true);
      // A second tool call in the same session must not disturb the first.
      coalescer.submit("session-1", "call-2", other, () => true);
      vi.advanceTimersByTime(500);
      expect(held).toHaveBeenCalledTimes(1);
      expect(other).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("publishes a held update a full window after the last publish", () => {
    vi.useFakeTimers();
    try {
      const coalescer = new ToolUpdateCoalescer({ intervalMs: 500 });
      const empty = vi.fn();
      const output = vi.fn();
      const held = vi.fn();
      // An empty update opens a window whose timer is armed for t=500.
      coalescer.submit("session-1", "call-1", empty, () => false);
      // Output arrives before that timer fires and is published immediately;
      // the armed timer must not then publish the next update too early.
      vi.advanceTimersByTime(400);
      coalescer.submit("session-1", "call-1", output, () => true);
      expect(output).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(50);
      coalescer.submit("session-1", "call-1", held, () => true);
      vi.advanceTimersByTime(100);
      // The held update belongs to the window opened by the output at t=400,
      // so it is published at t=900, not at t=500.
      expect(held).not.toHaveBeenCalled();
      vi.advanceTimersByTime(400);
      expect(held).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("publishes the first output immediately after an empty update outlives its window", () => {
    vi.useFakeTimers();
    try {
      const coalescer = new ToolUpdateCoalescer({ intervalMs: 500 });
      const empty = vi.fn();
      const output = vi.fn();
      coalescer.submit("session-1", "call-1", empty, () => false);
      // The empty update's window expires without any output having arrived.
      vi.advanceTimersByTime(600);
      // The stream is still waiting for its first output, so it goes out at once.
      coalescer.submit("session-1", "call-1", output, () => true);
      expect(output).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not check for output once the tool call has published", () => {
    vi.useFakeTimers();
    try {
      const coalescer = new ToolUpdateCoalescer({ intervalMs: 500 });
      const hasOutput = vi.fn(() => true);
      coalescer.submit("session-1", "call-1", vi.fn(), hasOutput);
      expect(hasOutput).toHaveBeenCalledTimes(1);
      coalescer.submit("session-1", "call-1", vi.fn(), hasOutput);
      // The tool call has published already, so the check is not needed.
      expect(hasOutput).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("counts only the tool calls with a held update", () => {
    vi.useFakeTimers();
    try {
      const coalescer = new ToolUpdateCoalescer({ intervalMs: 500 });
      coalescer.submit("session-1", "call-1", vi.fn(), () => true);
      expect(coalescer.heldCount).toBe(0);
      coalescer.submit("session-1", "call-1", vi.fn(), () => true);
      expect(coalescer.heldCount).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

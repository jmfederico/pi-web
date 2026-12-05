import { describe, expect, it, vi } from "vitest";
import { PiSessionService } from "./piSessionService.js";
import { CapturingSessionEventHub, fakeRuntime, runtimeCreator, sessionGateway, sessionRecord, sessionRef, testModelRuntime } from "./piSessionService.testSupport.js";

const TEST_AGENT_DIR = "/tmp/pi-web-test-agent";

/** The SDK's shape for a streamed tool update: the full accumulated output. */
function toolUpdate(text: string) {
  return { content: [{ type: "text", text }], details: { truncated: false } };
}

/** The SDK's shape for the empty update a tool opens with. */
function emptyToolUpdate() {
  return { content: [], details: undefined };
}

/** The tools the SDK's registry reports for the built-in Bash tool. */
const BUILTIN_BASH_TOOLS = [{ name: "bash", sourceInfo: { path: "builtin:bash" } }];

describe("PiSessionService streamed tool output", () => {
  function toolService(coalesceMs: number, tools: readonly { name: string; sourceInfo?: { path: string } }[] = BUILTIN_BASH_TOOLS) {
    const fake = fakeRuntime("session-1");
    fake.session.getAllTools = () => tools;
    const events = new CapturingSessionEventHub();
    const service = new PiSessionService(events, {
      agentDir: TEST_AGENT_DIR,
      modelRuntime: testModelRuntime,
      createAgentRuntime: runtimeCreator(fake.runtime),
      sessionManager: sessionGateway([sessionRecord("session-1")]),
      heartbeatIntervalMs: 60_000,
      toolUpdateCoalesceMs: coalesceMs,
    });
    return { fake, service, events };
  }

  const toolUpdates = (events: CapturingSessionEventHub) =>
    events.sessionEvents.flatMap(({ event }) => event.type === "tool.update" ? [event] : []);

  /** Start a built-in Bash tool call, as the SDK does. */
  const startBash = (fake: ReturnType<typeof fakeRuntime>, toolCallId = "call-1"): void => {
    fake.emit({ type: "tool_execution_start", toolCallId, toolName: "bash", args: { command: "ls" } });
  };

  it("publishes the first output immediately", async () => {
    vi.useFakeTimers();
    const { fake, service, events } = toolService(500);
    try {
      await service.start("/workspace");
      startBash(fake);
      fake.emit({ type: "tool_execution_update", toolCallId: "call-1", toolName: "bash", partialResult: toolUpdate("hello") });
      expect(toolUpdates(events)).toHaveLength(1);
      expect(toolUpdates(events)[0]).toMatchObject({ type: "tool.update", toolCallId: "call-1", text: "hello" });
    } finally {
      await service.dispose();
      vi.useRealTimers();
    }
  });

  it("holds intermediate updates and publishes the latest one", async () => {
    vi.useFakeTimers();
    const { fake, service, events } = toolService(500);
    try {
      await service.start("/workspace");
      startBash(fake);
      fake.emit({ type: "tool_execution_update", toolCallId: "call-1", toolName: "bash", partialResult: toolUpdate("hello") });
      fake.emit({ type: "tool_execution_update", toolCallId: "call-1", toolName: "bash", partialResult: toolUpdate("hello world") });
      fake.emit({ type: "tool_execution_update", toolCallId: "call-1", toolName: "bash", partialResult: toolUpdate("hello world again") });
      // The window is open: only the first update has gone out.
      expect(toolUpdates(events)).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(500);
      // The window closed on the latest update; the superseded one is gone.
      const published = toolUpdates(events);
      expect(published).toHaveLength(2);
      expect(published[1]).toMatchObject({ text: "hello world again" });
    } finally {
      await service.dispose();
      vi.useRealTimers();
    }
  });

  it("does not spend the first window on the empty update a tool opens with", async () => {
    vi.useFakeTimers();
    const { fake, service, events } = toolService(500);
    try {
      await service.start("/workspace");
      startBash(fake);
      fake.emit({ type: "tool_execution_update", toolCallId: "call-1", toolName: "bash", partialResult: emptyToolUpdate() });
      // The empty update carries no output, so it is not published yet.
      expect(toolUpdates(events)).toHaveLength(0);
      fake.emit({ type: "tool_execution_update", toolCallId: "call-1", toolName: "bash", partialResult: toolUpdate("hello") });
      // The first update that carries output is published immediately.
      expect(toolUpdates(events)).toHaveLength(1);
      expect(toolUpdates(events)[0]).toMatchObject({ text: "hello" });
    } finally {
      await service.dispose();
      vi.useRealTimers();
    }
  });

  it("publishes every update of a tool that is not the built-in Bash tool", async () => {
    vi.useFakeTimers();
    const { fake, service, events } = toolService(500, [{ name: "read", sourceInfo: { path: "builtin:read" } }]);
    try {
      await service.start("/workspace");
      fake.emit({ type: "tool_execution_start", toolCallId: "call-1", toolName: "read", args: {} });
      fake.emit({ type: "tool_execution_update", toolCallId: "call-1", toolName: "read", partialResult: toolUpdate("one") });
      fake.emit({ type: "tool_execution_update", toolCallId: "call-1", toolName: "read", partialResult: toolUpdate("one two") });
      fake.emit({ type: "tool_execution_update", toolCallId: "call-1", toolName: "read", partialResult: toolUpdate("one two three") });
      // Another tool's updates are never coalesced: the browser keeps the
      // fields an earlier update carried, so dropping one could change what
      // it displays.
      expect(toolUpdates(events).map((event) => event.text)).toEqual(["one", "one two", "one two three"]);
    } finally {
      await service.dispose();
      vi.useRealTimers();
    }
  });

  it("publishes every update of an extension tool that overrides bash", async () => {
    vi.useFakeTimers();
    // The extension registers its own tool under the built-in tool's name, so
    // the name alone does not identify the built-in tool.
    const { fake, service, events } = toolService(500, [{ name: "bash", sourceInfo: { path: "/home/user/.pi/agent/extensions/bash.js" } }]);
    try {
      await service.start("/workspace");
      startBash(fake);
      fake.emit({ type: "tool_execution_update", toolCallId: "call-1", toolName: "bash", partialResult: toolUpdate("one") });
      fake.emit({ type: "tool_execution_update", toolCallId: "call-1", toolName: "bash", partialResult: toolUpdate("one two") });
      fake.emit({ type: "tool_execution_update", toolCallId: "call-1", toolName: "bash", partialResult: toolUpdate("one two three") });
      expect(toolUpdates(events).map((event) => event.text)).toEqual(["one", "one two", "one two three"]);
    } finally {
      await service.dispose();
      vi.useRealTimers();
    }
  });

  it("publishes every update when coalescing is disabled", async () => {
    vi.useFakeTimers();
    const { fake, service, events } = toolService(0);
    try {
      await service.start("/workspace");
      startBash(fake);
      for (const text of ["one", "two", "three"]) {
        fake.emit({ type: "tool_execution_update", toolCallId: "call-1", toolName: "bash", partialResult: toolUpdate(text) });
      }
      expect(toolUpdates(events).map((event) => event.text)).toEqual(["one", "two", "three"]);
    } finally {
      await service.dispose();
      vi.useRealTimers();
    }
  });

  it("drops a held update when the tool completes", async () => {
    vi.useFakeTimers();
    const { fake, service, events } = toolService(500);
    try {
      await service.start("/workspace");
      startBash(fake);
      fake.emit({ type: "tool_execution_update", toolCallId: "call-1", toolName: "bash", partialResult: toolUpdate("hello") });
      fake.emit({ type: "tool_execution_update", toolCallId: "call-1", toolName: "bash", partialResult: toolUpdate("hello world") });
      fake.emit({ type: "tool_execution_end", toolCallId: "call-1", toolName: "bash", result: toolUpdate("hello world") });
      await vi.advanceTimersByTimeAsync(500);
      // The completion event carries the complete result, so the held update
      // is redundant and never reaches the browser.
      expect(toolUpdates(events)).toHaveLength(1);
      expect(toolUpdates(events)[0]).toMatchObject({ text: "hello" });
    } finally {
      await service.dispose();
      vi.useRealTimers();
    }
  });

  it("keeps a nested tool's output inside its parent result", async () => {
    const { fake, service, events } = toolService(500);
    try {
      await service.start("/workspace");
      fake.emit({
        type: "tool_execution_update",
        toolCallId: "child-1",
        toolName: "bash",
        parentToolCallId: "parent-1",
        partialResult: toolUpdate("nested output"),
      });
      // A nested tool's output belongs to its parent's result, so it is not
      // published as a tool update of its own.
      expect(toolUpdates(events)).toEqual([]);
      expect(events.sessionEvents.some(({ event }) => event.type === "pi.event")).toBe(true);
    } finally {
      await service.dispose();
    }
  });

  it("does not publish an update that arrives while the session is aborted", async () => {
    vi.useFakeTimers();
    const { fake, service, events } = toolService(500);
    try {
      await service.start("/workspace");
      startBash(fake);
      fake.emit({ type: "tool_execution_update", toolCallId: "call-1", toolName: "bash", partialResult: toolUpdate("older text") });
      fake.emit({ type: "tool_execution_update", toolCallId: "call-1", toolName: "bash", partialResult: toolUpdate("older text") });
      await vi.advanceTimersByTimeAsync(500);
      const before = toolUpdates(events).length;
      // Aborting the session leaves the runtime's listener attached, so the
      // abort can publish an update. It must not be held and published after
      // the session has stopped.
      fake.session.abort = () => {
        fake.emit({ type: "tool_execution_update", toolCallId: "call-1", toolName: "bash", partialResult: toolUpdate("during abort") });
        return Promise.resolve();
      };
      await service.abort(sessionRef("session-1"));
      await vi.advanceTimersByTimeAsync(500);
      expect(toolUpdates(events)).toHaveLength(before);
    } finally {
      await service.dispose();
      vi.useRealTimers();
    }
  });

  it("does not publish a held update after the session is closed", async () => {
    vi.useFakeTimers();
    const { fake, service, events } = toolService(500);
    try {
      await service.start("/workspace");
      startBash(fake);
      fake.emit({ type: "tool_execution_update", toolCallId: "call-1", toolName: "bash", partialResult: toolUpdate("older text") });
      fake.emit({ type: "tool_execution_update", toolCallId: "call-1", toolName: "bash", partialResult: toolUpdate("older text") });
      const before = toolUpdates(events).length;
      await service.stop(sessionRef("session-1"));
      await vi.advanceTimersByTimeAsync(500);
      expect(toolUpdates(events)).toHaveLength(before);
    } finally {
      await service.dispose();
      vi.useRealTimers();
    }
  });

  it("carries the tool output in both the text and the structured content", async () => {
    vi.useFakeTimers();
    const { fake, service, events } = toolService(0);
    try {
      await service.start("/workspace");
      startBash(fake);
      fake.emit({ type: "tool_execution_update", toolCallId: "call-1", toolName: "bash", partialResult: toolUpdate("output") });
      const [event] = toolUpdates(events);
      // The browser reads the plain text for the default view and the
      // structured content for custom tool renderers, so both are carried.
      expect(event?.text).toBe("output");
      expect(event?.content).toEqual([{ type: "text", text: "output" }]);
    } finally {
      await service.dispose();
      vi.useRealTimers();
    }
  });
});

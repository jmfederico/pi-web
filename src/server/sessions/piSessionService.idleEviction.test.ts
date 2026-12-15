import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createEventBus } from "../../piSdk.js";
import { PiSessionEventConnections } from "./piSessionEventConnections.js";
import { PiSessionService } from "./piSessionService.js";
import { CapturingSessionEventHub, emptyArchiveStore, fakeRuntime, sessionGateway, sessionRecord, sessionRef, testModelRuntime } from "./piSessionService.testSupport.js";

const ref = sessionRef("session-1");
const minute = 60_000;

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => { resolve = settle; });
  return { promise, resolve };
}

function fixture(timeout = minute) {
  vi.useFakeTimers();
  const first = fakeRuntime();
  const next = fakeRuntime();
  const bus = createEventBus();
  const sessionEvents = new PiSessionEventConnections();
  const hub = new CapturingSessionEventHub();
  const gateway = sessionGateway([sessionRecord(ref.id)]);
  let opened = false;
  const createRuntime = vi.fn(() => {
    if (!opened) {
      opened = true;
      sessionEvents.register(first.session, bus);
      return Promise.resolve(first.runtime);
    }
    return Promise.resolve(next.runtime);
  });
  const evicted = deferred();
  const onSessionRuntimeEvicted = vi.fn(() => { evicted.resolve(); });
  const service = new PiSessionService(hub, {
    agentDir: "/tmp/pi-web-test-agent", modelRuntime: testModelRuntime,
    sessionManager: gateway, archiveStore: emptyArchiveStore(), sessionEvents,
    createAgentRuntime: createRuntime, sessionIdleEvictionMs: timeout,
    heartbeatIntervalMs: 1000, idleNow: () => Date.now(), onSessionRuntimeEvicted,
  });
  return { service, gateway, hub, bus, first, next, createRuntime, onSessionRuntimeEvicted, evicted: evicted.promise };
}

afterEach(() => { vi.useRealTimers(); });

interface EvictionProposal {
  idleMs: number;
  veto: () => void;
}

function isEvictionProposal(data: unknown): data is EvictionProposal {
  return typeof data === "object" && data !== null && "idleMs" in data && typeof data.idleMs === "number"
    && "veto" in data && typeof data.veto === "function";
}

function listenForEviction(bus: ReturnType<typeof createEventBus>, handler: (proposal: EvictionProposal) => void) {
  return bus.on("pi-web:session-before-idle-eviction", (data) => {
    if (!isEvictionProposal(data)) throw new Error("Invalid eviction proposal");
    handler(data);
  });
}

describe("idle runtime eviction", () => {
  it("retries a veto in the same idle period, closes without archiving, and reopens for a prompt", async () => {
    const f = fixture();
    const ages: number[] = [];
    listenForEviction(f.bus, ({ idleMs, veto }) => {
      ages.push(idleMs);
      if (ages.length === 1) veto();
    });
    try {
      await f.service.commands(ref);
      await vi.advanceTimersByTimeAsync(minute);
      expect(ages).toEqual([]);
      await vi.advanceTimersByTimeAsync(minute);
      expect(ages).toHaveLength(1);
      expect(f.first.calls.dispose).toBe(0);
      await vi.advanceTimersByTimeAsync(minute);
      expect(ages[1]).toBe((ages[0] ?? 0) + minute);
      await f.evicted;
      expect(f.first.calls.dispose).toBe(1);
      expect(f.onSessionRuntimeEvicted).toHaveBeenCalledExactlyOnceWith(ref.cwd);
      await expect(f.service.listCatalogSessions(ref.cwd)).resolves.toMatchObject([{ id: ref.id, runtime: "not-hosted", archived: false }]);
      await f.service.prompt(ref, "continue");
      expect(f.next.calls.prompt.map(({ text }) => text)).toEqual(["continue"]);
      expect(f.createRuntime).toHaveBeenCalledTimes(2);
    } finally { await f.service.dispose(); }
  });

  it("does not run when disabled or close a runtime without a reopenable transcript", async () => {
    const disabled = fixture(0);
    try {
      await disabled.service.commands(ref);
      await vi.advanceTimersByTimeAsync(3 * minute);
      expect(disabled.first.calls.dispose).toBe(0);
    } finally { await disabled.service.dispose(); }

    const missing = fixture();
    const resolve = vi.spyOn(missing.gateway, "resolveSessionFile");
    try {
      await missing.service.commands(ref);
      resolve.mockResolvedValue(undefined);
      await vi.advanceTimersByTimeAsync(3 * minute);
      expect(missing.first.calls.dispose).toBe(0);
    } finally { await missing.service.dispose(); }
  });

  it("leaves viewed sessions hosted without treating passive reads as new activity", async () => {
    const f = fixture();
    const socket = Object.assign(new EventEmitter(), { OPEN: 1, readyState: 1, send: vi.fn(), terminate: vi.fn() });
    f.hub.add(ref.id, socket);
    try {
      await f.service.commands(ref);
      await vi.advanceTimersByTimeAsync(2 * minute);
      expect(f.first.calls.dispose).toBe(0);
      socket.emit("close");
      for (let i = 0; i < 4; i += 1) {
        await f.service.transcriptSnapshot(ref);
        await vi.advanceTimersByTimeAsync(minute / 2);
      }
      expect(f.first.calls.dispose).toBe(0);
      await vi.advanceTimersByTimeAsync(minute);
      await f.evicted;
      expect(f.first.calls.dispose).toBe(1);
    } finally { await f.service.dispose(); }
  });

  it("protects queued work and starts a fresh idle period after it settles", async () => {
    const f = fixture();
    try {
      await f.service.commands(ref);
      f.first.session.pendingMessageCount = 1;
      await vi.advanceTimersByTimeAsync(2 * minute);
      expect(f.first.calls.dispose).toBe(0);
      f.first.session.pendingMessageCount = 0;
      await vi.advanceTimersByTimeAsync(minute);
      expect(f.first.calls.dispose).toBe(0);
      await vi.advanceTimersByTimeAsync(minute);
      await f.evicted;
      expect(f.first.calls.dispose).toBe(1);
    } finally { await f.service.dispose(); }
  });

  it("lets an abandoned fork picker expire when the session is no longer viewed", async () => {
    const f = fixture();
    const socket = Object.assign(new EventEmitter(), { OPEN: 1, readyState: 1, send: vi.fn(), terminate: vi.fn() });
    f.hub.add(ref.id, socket);
    f.first.session.getUserMessagesForForking = () => [{ entryId: "entry-1", text: "An earlier prompt" }];
    try {
      const picker = await f.service.runCommand(ref, "/fork");
      if (picker.type !== "select") throw new Error("Expected a fork picker");
      await vi.advanceTimersByTimeAsync(2 * minute);
      expect(f.first.calls.dispose).toBe(0);
      socket.emit("close");
      await vi.advanceTimersByTimeAsync(minute);
      await f.evicted;
      expect(f.first.calls.dispose).toBe(1);
      await expect(f.service.respondToCommand(ref, picker.requestId, "entry-1")).resolves.toMatchObject({
        type: "unsupported", presentation: { feedback: { code: "requestExpired" } },
      });
    } finally { await f.service.dispose(); }
  });

  it("keeps a parked extension dialog until it is resolved", async () => {
    const f = fixture();
    const controller = new AbortController();
    try {
      await f.service.commands(ref);
      const answer = f.first.session.extensionRunner.getUIContext().confirm("Continue?", "Waiting for input", { signal: controller.signal });
      await vi.advanceTimersByTimeAsync(2 * minute);
      expect(f.first.calls.dispose).toBe(0);
      controller.abort();
      await expect(answer).resolves.toBe(false);
      await vi.advanceTimersByTimeAsync(minute);
      await f.evicted;
      expect(f.first.calls.dispose).toBe(1);
    } finally { controller.abort(); await f.service.dispose(); }
  });

  it("rechecks idle eligibility if a request arrives during the transcript lookup", async () => {
    const f = fixture();
    const lookup = deferred<Awaited<ReturnType<typeof f.gateway.resolveSessionFile>>>();
    const resolve = vi.spyOn(f.gateway, "resolveSessionFile");
    try {
      await f.service.commands(ref);
      const saved = await f.gateway.resolveSessionFile(ref.cwd, ref.id);
      resolve.mockReturnValueOnce(lookup.promise);
      await vi.advanceTimersByTimeAsync(2 * minute);
      await f.service.prompt(ref, "don't close me");
      lookup.resolve(saved);
      await vi.advanceTimersByTimeAsync(0);
      expect(f.first.calls.dispose).toBe(0);
      expect(f.first.calls.prompt.map(({ text }) => text)).toEqual(["don't close me"]);
    } finally { lookup.resolve(undefined); await f.service.dispose(); }
  });

  it("waits for committed teardown before reopening a runtime", async () => {
    const f = fixture();
    const started = deferred();
    const teardown = deferred();
    vi.spyOn(f.first.runtime, "dispose").mockImplementationOnce(() => {
      started.resolve();
      return teardown.promise;
    });
    try {
      await f.service.commands(ref);
      await vi.advanceTimersByTimeAsync(2 * minute);
      await started.promise;
      const prompt = f.service.prompt(ref, "wait for close");
      await vi.advanceTimersByTimeAsync(0);
      expect(f.createRuntime).toHaveBeenCalledOnce();
      teardown.resolve();
      await prompt;
      expect(f.next.calls.prompt.map(({ text }) => text)).toEqual(["wait for close"]);
    } finally { teardown.resolve(); await f.service.dispose(); }
  });
});

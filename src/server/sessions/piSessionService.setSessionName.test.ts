import { describe, expect, it, vi } from "vitest";
import type { PiSessionServiceDependencies } from "./piSessionService.js";
import { PiSessionService } from "./piSessionService.js";
import { CapturingSessionEventHub, fakeRuntime, runtimeCreator, sessionGateway, sessionRecord, sessionRef, testModelRuntime } from "./piSessionService.testSupport.js";

const TEST_AGENT_DIR = "/tmp/pi-web-test-agent";

function createService(options: { archived?: boolean } = {}) {
  const fake = fakeRuntime("rename-session");
  const events = new CapturingSessionEventHub();
  const createAgentRuntime = vi.fn(runtimeCreator(fake.runtime));
  const service = new PiSessionService(events, {
    agentDir: TEST_AGENT_DIR,
    modelRuntime: testModelRuntime,
    createAgentRuntime,
    ...(options.archived === true ? { archiveStore: archivedStore("rename-session") } : {}),
    sessionManager: sessionGateway([sessionRecord("rename-session")]),
    heartbeatIntervalMs: 60_000,
  });
  return { service, events, fake, createAgentRuntime };
}

function archivedStore(sessionId: string): NonNullable<PiSessionServiceDependencies["archiveStore"]> {
  const record = { sessionId, cwd: "/workspace", archivedAt: "2026-01-02T00:00:00.000Z", archivePath: "/archive/rename-session.jsonl" };
  return {
    list: () => Promise.resolve([]),
    get: (candidate) => Promise.resolve(candidate === sessionId ? record : undefined),
    archive: () => Promise.resolve(record),
    restore: () => Promise.resolve(),
    isArchived: () => Promise.resolve(true),
  };
}

describe("PiSessionService session names", () => {
  it("stores the normalized name and publishes it to the session and every client", async () => {
    const { service, events, fake } = createService();

    await expect(service.setSessionName(sessionRef("rename-session"), "  Release \n notes ")).resolves.toEqual({ name: "Release notes" });
    expect(fake.session.sessionName).toBe("Release notes");
    expect(events.sessionEvents).toContainEqual({ sessionId: "rename-session", event: { type: "session.name", sessionId: "rename-session", name: "Release notes" } });
    expect(events.globalEvents).toContainEqual({ type: "session.name", sessionId: "rename-session", name: "Release notes" });

    // A second rename publishes the new name rather than repeating the first.
    await expect(service.setSessionName(sessionRef("rename-session"), "Release notes v2")).resolves.toEqual({ name: "Release notes v2" });
    expect(events.globalEvents.filter((event) => event.type === "session.name")).toEqual([
      { type: "session.name", sessionId: "rename-session", name: "Release notes" },
      { type: "session.name", sessionId: "rename-session", name: "Release notes v2" },
    ]);
    await service.dispose();
  });

  it("rejects a name that cannot label a session without opening the runtime", async () => {
    const { service, events, createAgentRuntime } = createService();

    await expect(service.setSessionName(sessionRef("rename-session"), " \n\t ")).rejects.toThrow("Session name cannot be empty");
    await expect(service.setSessionName(sessionRef("rename-session"), undefined)).rejects.toThrow("Session name cannot be empty");
    // Validation must not load a session as a side effect of a rejected name.
    expect(createAgentRuntime).not.toHaveBeenCalled();
    expect(events.globalEvents).toEqual([]);
    await service.dispose();
  });

  it("keeps an archived session read-only without opening the runtime", async () => {
    const { service, fake, events, createAgentRuntime } = createService({ archived: true });

    await expect(service.setSessionName(sessionRef("rename-session"), "Release notes")).rejects.toThrow("Archived sessions are read-only");

    expect(createAgentRuntime).not.toHaveBeenCalled();
    expect(fake.session.sessionName).toBeUndefined();
    expect(events.globalEvents).toEqual([]);
    await service.dispose();
  });
});

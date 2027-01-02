import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { PiSessionService } from "./piSessionService.js";
import { SessionNotificationStore } from "./sessionNotificationStore.js";
import { CapturingSessionEventHub, emptyArchiveStore, fakeRuntime, fakeSessionManager, resolveSessionFileFromList, runtimeCreator, sessionGateway, sessionRecord, sessionRef, testModelRuntime } from "./piSessionService.testSupport.js";

const TEST_AGENT_DIR = "/tmp/pi-web-test-agent";

describe("PiSessionService archive and cleanup", () => {
  it("clears an active notification inbox when archiving", async () => {
    const store = new SessionNotificationStore({ daemonInstanceId: "daemon-archive-test" });
    const hub = new CapturingSessionEventHub();
    const fake = fakeRuntime("archive-notification-session", {
      sessionManager: fakeSessionManager("/workspace", { getSessionId: () => "archive-notification-session" }),
    });
    const service = new PiSessionService(hub, {
      agentDir: TEST_AGENT_DIR,
      modelRuntime: testModelRuntime,
      notificationStore: store,
      createAgentRuntime: runtimeCreator(fake.runtime),
      archiveStore: {
        list: () => Promise.resolve([]),
        get: () => Promise.resolve(undefined),
        archive: (input) => Promise.resolve({ sessionId: input.sessionId, cwd: input.cwd, archivedAt: "2026-01-03T00:00:00.000Z" }),
        restore: () => Promise.resolve(),
        isArchived: () => Promise.resolve(false),
      },
      sessionManager: sessionGateway([sessionRecord("archive-notification-session")]),
      heartbeatIntervalMs: 60_000,
    });

    await service.status(sessionRef("archive-notification-session"));
    const generation = store.currentGeneration("archive-notification-session", resolve("/workspace"));
    if (generation === undefined) throw new Error("expected active notification generation");
    store.addNotification(generation, "archive me", "warning");

    await service.archive(sessionRef("archive-notification-session"));

    expect(() => store.inboxSnapshot("archive-notification-session", "/workspace")).toThrow("Session not found");
    expect(hub.notificationSummaryEvents.at(-1)).toMatchObject({
      summary: { sessionId: "archive-notification-session", retainedCount: 0 },
    });
    await service.dispose();
  });

  it("bridges omitted archive rows only for descendant actions, keeping the real parent", async () => {
    const root = sessionRecord("root");
    const leaf = { ...sessionRecord("leaf"), parentSessionPath: "/sessions/second.jsonl" };
    const archived = { cwd: root.cwd, archivedAt: "2026-01-02T00:00:00.000Z" };
    const archiveStore = emptyArchiveStore();
    archiveStore.list = () => Promise.resolve([
      { ...archived, sessionId: "first", originalPath: "/sessions/first.jsonl", parentSessionPath: root.path },
      { ...archived, sessionId: "second", originalPath: leaf.parentSessionPath, parentSessionPath: "/sessions/first.jsonl" },
    ]);
    const service = new PiSessionService(new CapturingSessionEventHub(), {
      agentDir: TEST_AGENT_DIR, modelRuntime: testModelRuntime, sessionManager: sessionGateway([root, leaf]), archiveStore,
    });
    try {
      const scoped = await service.list(root.cwd, { archived: false });
      expect(scoped.map(({ id }) => id).sort()).toEqual(["leaf", "root"]);
      expect(scoped.find(({ id }) => id === leaf.id)).toMatchObject({
        parentSessionPath: leaf.parentSessionPath, archiveTreeParentPath: root.path,
      });
      const current = await service.listCatalogSessions(root.cwd, undefined, false);
      expect(current.find(({ id }) => id === leaf.id)).not.toHaveProperty("parentSessionId");
    } finally {
      await service.dispose();
    }
  });

  it("archives a session subtree within the root workspace", async () => {
    const archivedInputs: string[] = [];
    const root = sessionRecord("root");
    const directChild = { ...sessionRecord("direct-child"), path: "/sessions/direct-child.jsonl", parentSessionPath: root.path };
    const archivedChild = { ...sessionRecord("archived-child"), path: "/sessions/archived-child.jsonl", parentSessionPath: root.path };
    const grandchild = { ...sessionRecord("grandchild"), path: "/sessions/grandchild.jsonl", parentSessionPath: archivedChild.path };
    const otherWorkspaceChild = { ...sessionRecord("other-child", "/other"), path: "/sessions/other-child.jsonl", parentSessionPath: root.path };
    const fake = fakeRuntime("root", { sessionFile: root.path });
    const notificationStore = new SessionNotificationStore({ daemonInstanceId: "daemon-tree-test" });
    const archivedRegistration = notificationStore.registerSession("archived-child", "/workspace");
    notificationStore.addNotification(archivedRegistration.generation, "residual archived child", "warning");
    const service = new PiSessionService(new CapturingSessionEventHub(), {
      agentDir: TEST_AGENT_DIR,
      modelRuntime: testModelRuntime,
      notificationStore,
      createAgentRuntime: runtimeCreator(fake.runtime),
      archiveStore: {
        list: () => Promise.resolve([{ sessionId: "archived-child", cwd: "/workspace", archivedAt: "2026-01-02T00:00:00.000Z", originalPath: archivedChild.path, archivePath: "/archive/archived-child.jsonl", created: "2026-01-01T00:00:00.000Z", modified: "2026-01-01T00:01:00.000Z", messageCount: 1, firstMessage: "archived", parentSessionPath: root.path }]),
        get: () => Promise.resolve(undefined),
        archive: (input) => {
          archivedInputs.push(input.sessionId);
          return Promise.resolve({ sessionId: input.sessionId, cwd: input.cwd, archivedAt: "2026-01-03T00:00:00.000Z" });
        },
        restore: () => Promise.resolve(),
        isArchived: () => Promise.resolve(false),
      },
      sessionManager: {
        create: () => fakeSessionManager(),
        list: (cwd) => Promise.resolve(cwd === "/workspace" ? [root, directChild, grandchild] : [otherWorkspaceChild]),
        listAll: () => Promise.resolve([]),
        invalidateSessionFile: () => undefined,
        resolveSessionFile: resolveSessionFileFromList((cwd) => Promise.resolve(cwd === "/workspace" ? [root, directChild, archivedChild, grandchild] : [otherWorkspaceChild])),
        open: () => fakeSessionManager(),
      },
      heartbeatIntervalMs: 60_000,
    });

    await service.status(sessionRef("root"));
    await expect(service.archiveTree(sessionRef("roo"))).rejects.toThrow("Session not found");
    expect(archivedInputs).toEqual([]);
    expect(service.activeCount()).toBe(1);
    await expect(service.archiveTree(sessionRef("root"))).resolves.toEqual({
      archived: true,
      sessionIds: ["root", "direct-child", "grandchild"],
      archivedCount: 3,
      skippedAlreadyArchivedCount: 1,
    });
    expect(archivedInputs).toEqual(["root", "direct-child", "grandchild"]);
    expect(() => notificationStore.inboxSnapshot("archived-child", "/workspace")).toThrow("Session not found");

    await service.dispose();
  });

  it("defensively removes residual notification state while listing archived sessions", async () => {
    const store = new SessionNotificationStore({ daemonInstanceId: "daemon-reconcile-test" });
    const registration = store.registerSession("archived", "/workspace");
    store.addNotification(registration.generation, "residual", "error");
    const hub = new CapturingSessionEventHub();
    const archivedRecord = {
      sessionId: "archived",
      cwd: "/workspace",
      archivedAt: "2026-01-02T00:00:00.000Z",
      originalPath: "/sessions/archived.jsonl",
      archivePath: "/archive/archived.jsonl",
    };
    const service = new PiSessionService(hub, {
      agentDir: TEST_AGENT_DIR,
      modelRuntime: testModelRuntime,
      notificationStore: store,
      archiveStore: {
        list: () => Promise.resolve([archivedRecord]),
        get: () => Promise.resolve(undefined),
        archive: () => Promise.reject(new Error("archive should not be called")),
        restore: () => Promise.resolve(),
        isArchived: () => Promise.resolve(true),
      },
      sessionManager: sessionGateway([]),
      heartbeatIntervalMs: 60_000,
    });

    await service.list("/workspace");

    expect(store.catalogSnapshot().sessions).toEqual([]);
    expect(() => store.inboxSnapshot("archived", "/workspace")).toThrow("Session not found");
    expect(hub.notificationSummaryEvents.at(-1)).toMatchObject({ summary: { sessionId: "archived", retainedCount: 0 } });
    await service.dispose();
  });

  it("does not register notifications while opening an archived session read-only", async () => {
    const notificationStore = new SessionNotificationStore({ daemonInstanceId: "daemon-archived-open-test" });
    const archivedRuntime = fakeRuntime("archived", {
      bindExtensions: (bindings) => {
        bindings.uiContext?.notify("archived startup", "error");
        return Promise.resolve();
      },
    });
    const archivedRecord = { sessionId: "archived", cwd: "/workspace", archivedAt: "2026-01-02T00:00:00.000Z", archivePath: "/archive/archived.jsonl" };
    const hub = new CapturingSessionEventHub();
    const service = new PiSessionService(hub, {
      agentDir: TEST_AGENT_DIR,
      modelRuntime: testModelRuntime,
      notificationStore,
      createAgentRuntime: runtimeCreator(archivedRuntime.runtime),
      archiveStore: {
        list: () => Promise.resolve([archivedRecord]),
        get: () => Promise.resolve(archivedRecord),
        archive: () => Promise.reject(new Error("archive should not be called")),
        restore: () => Promise.resolve(),
        isArchived: () => Promise.resolve(true),
      },
      sessionManager: sessionGateway([]),
      heartbeatIntervalMs: 60_000,
    });

    await service.status(sessionRef("archived"));

    expect(notificationStore.catalogSnapshot().sessions).toEqual([]);
    expect(() => notificationStore.inboxSnapshot("archived", "/workspace")).toThrow("Session not found");
    expect(hub.sessionEvents).toContainEqual({
      sessionId: "archived",
      event: { type: "command.output", level: "error", message: "archived startup" },
    });
    await service.dispose();
  });

  it("permanently deletes only exact archived session ids in the requested cwd", async () => {
    const deletedSessionIds: string[] = [];
    const notificationStore = new SessionNotificationStore({ daemonInstanceId: "daemon-delete-test" });
    const registration = notificationStore.registerSession("archived", "/workspace");
    notificationStore.addNotification(registration.generation, "delete me", "info");
    const archivedRecord = { sessionId: "archived", cwd: "/workspace", archivedAt: "2026-01-02T00:00:00.000Z", archivePath: "/archive/archived.jsonl" };
    const service = new PiSessionService(new CapturingSessionEventHub(), {
      agentDir: TEST_AGENT_DIR,
      modelRuntime: testModelRuntime,
      notificationStore,
      archiveStore: {
        list: () => Promise.resolve([{ ...archivedRecord, sessionId: "archived-extended" }, archivedRecord]),
        get: () => Promise.resolve(undefined),
        archive: () => { throw new Error("archive should not be called for records that already have archive files"); },
        restore: () => Promise.resolve(),
        isArchived: () => Promise.resolve(false),
        deleteArchived: (sessionId) => {
          deletedSessionIds.push(sessionId);
          return Promise.resolve();
        },
      },
      sessionManager: sessionGateway([sessionRecord("active")]),
      heartbeatIntervalMs: 60_000,
    });

    const result = await service.deleteArchivedMany([
      { id: "arch", cwd: "/workspace" },
      { id: "archived", cwd: "/workspace" },
      { id: "active", cwd: "/workspace" },
      { id: "archived", cwd: "/other" },
    ]);

    expect(result.deletedSessionIds).toEqual(["archived"]);
    expect(result.failures).toEqual([
      { sessionId: "arch", error: "Archived session not found" },
      { sessionId: "active", error: "Archived session not found" },
      { sessionId: "archived", error: "Archived session not found" },
    ]);
    expect(deletedSessionIds).toEqual(["archived"]);
    expect(notificationStore.catalogSnapshot().sessions).toEqual([]);
    await service.dispose();
  });

  it("clears residual notifications before restoring an archived session", async () => {
    const notificationStore = new SessionNotificationStore({ daemonInstanceId: "daemon-restore-test" });
    const registration = notificationStore.registerSession("archived", "/workspace");
    notificationStore.addNotification(registration.generation, "restore me", "info");
    const restore = vi.fn(() => Promise.resolve());
    const service = new PiSessionService(new CapturingSessionEventHub(), {
      agentDir: TEST_AGENT_DIR,
      modelRuntime: testModelRuntime,
      notificationStore,
      archiveStore: {
        list: () => Promise.resolve([]),
        get: () => Promise.resolve({ sessionId: "archived", cwd: "/workspace", archivedAt: "2026-01-02T00:00:00.000Z", archivePath: "/archive/archived.jsonl" }),
        archive: () => Promise.reject(new Error("archive should not be called")),
        restore,
        isArchived: () => Promise.resolve(true),
      },
      sessionManager: sessionGateway([]),
      heartbeatIntervalMs: 60_000,
    });

    await service.restore(sessionRef("archived"));

    expect(restore).toHaveBeenCalledWith("archived");
    expect(notificationStore.catalogSnapshot().sessions).toEqual([]);
    await service.dispose();
  });

  it("refuses to restore a busy archived runtime without aborting it", async () => {
    const archived = { sessionId: "busy-archived", cwd: "/workspace", archivedAt: "2026-01-02T00:00:00.000Z", archivePath: "/archive/busy.jsonl" };
    const busy = fakeRuntime("busy-archived", { isStreaming: true });
    const restore = vi.fn(() => Promise.resolve());
    const service = new PiSessionService(new CapturingSessionEventHub(), {
      agentDir: TEST_AGENT_DIR, modelRuntime: testModelRuntime,
      createAgentRuntime: runtimeCreator(busy.runtime), sessionManager: sessionGateway([]),
      archiveStore: {
        list: () => Promise.resolve([archived]), get: () => Promise.resolve(archived),
        archive: () => Promise.reject(new Error("unexpected archive")), restore, isArchived: () => Promise.resolve(true),
      },
    });
    await service.status(sessionRef("busy-archived"));
    await expect(service.restore(sessionRef("busy-archived"))).rejects.toThrow("Stop current session activity");
    expect(restore).not.toHaveBeenCalled();
    expect(busy.calls.abort).toBe(0);
    await service.dispose();
  });

  it.each(["restore", "delete"] as const)("reserves archived identity through %s persistence and releases it after failure", async (operation) => {
    const archived = { sessionId: "archived", cwd: "/workspace", archivedAt: "2026-01-02T00:00:00.000Z", archivePath: "/archive/archived.jsonl" };
    let entered!: () => void;
    const admitted = new Promise<void>((resolve) => { entered = resolve; });
    let fail!: (error: Error) => void;
    const pending = new Promise<never>((_resolve, reject) => { fail = reject; });
    const persist = () => { entered(); return pending; };
    const open = vi.fn(() => { throw new Error("must not open a runtime"); });
    const service = new PiSessionService(new CapturingSessionEventHub(), {
      agentDir: TEST_AGENT_DIR, modelRuntime: testModelRuntime,
      createAgentRuntime: open, sessionManager: sessionGateway([]),
      archiveStore: {
        list: () => Promise.resolve([archived]), get: () => Promise.resolve(archived),
        archive: () => Promise.reject(new Error("unexpected archive")),
        restore: persist, deleteArchivedMany: persist, isArchived: () => Promise.resolve(true),
      },
    });
    const result = operation === "restore"
      ? service.restore(sessionRef("archived")).then(() => undefined, (error: unknown) => error)
      : service.deleteArchivedMany([sessionRef("archived")]);
    await admitted;
    await expect(service.navigateTree(sessionRef("archived"), { targetId: "target", expectedLeafId: null, summary: { mode: "none" } })).rejects.toThrow("Stop current session activity");
    fail(new Error("persistence failed"));
    const outcome = await result;
    if (operation === "restore") expect(outcome).toBeInstanceOf(Error);
    else expect(outcome).toMatchObject({ deletedSessionIds: [], failures: [{ sessionId: "archived", error: "persistence failed" }] });
    await expect(service.navigateTree(sessionRef("archived"), { targetId: "target", expectedLeafId: null, summary: { mode: "none" } })).rejects.toThrow("Archived sessions are read-only");
    expect(open).not.toHaveBeenCalled();
    await service.dispose();
  });

  it("bulk archives inactive sessions oldest activity first without opening runtimes", async () => {
    const recordsByCwd = new Map([
      ["/one", [
        { ...sessionRecord("a", "/one"), modified: new Date("2026-01-03T00:00:00.000Z") },
        { ...sessionRecord("b", "/one"), modified: new Date("2026-01-01T00:00:00.000Z") },
      ]],
      ["/two", [{ ...sessionRecord("c", "/two"), modified: new Date("2026-01-02T00:00:00.000Z") }]],
    ]);
    const listCalls: string[] = [];
    const open = vi.fn(() => { throw new Error("bulk archive should not open inactive runtimes"); });
    const archiveMany = vi.fn((inputs: readonly { sessionId: string; cwd: string }[]) => Promise.resolve(inputs.map((input) => ({ sessionId: input.sessionId, cwd: input.cwd, archivedAt: "2026-01-03T00:00:00.000Z" }))));
    const notificationStore = new SessionNotificationStore({ daemonInstanceId: "daemon-bulk-archive-test" });
    for (const [sessionId, cwd] of [["a", "/one"], ["b", "/one"], ["c", "/two"]] as const) {
      const registration = notificationStore.registerSession(sessionId, cwd);
      notificationStore.addNotification(registration.generation, `notice ${sessionId}`, "info");
    }
    const service = new PiSessionService(new CapturingSessionEventHub(), {
      agentDir: TEST_AGENT_DIR,
      modelRuntime: testModelRuntime,
      notificationStore,
      archiveStore: {
        list: () => Promise.resolve([]),
        get: () => Promise.resolve(undefined),
        archive: (input) => Promise.resolve({ sessionId: input.sessionId, cwd: input.cwd, archivedAt: "2026-01-03T00:00:00.000Z" }),
        archiveMany,
        restore: () => Promise.resolve(),
        isArchived: () => Promise.resolve(false),
      },
      sessionManager: {
        create: () => fakeSessionManager(),
        list: (cwd) => {
          listCalls.push(cwd);
          return Promise.resolve(recordsByCwd.get(cwd) ?? []);
        },
        listAll: () => Promise.resolve([]),
        invalidateSessionFile: () => undefined,
        resolveSessionFile: () => Promise.resolve(undefined),
        open,
      },
      heartbeatIntervalMs: 60_000,
    });

    const result = await service.archiveMany([{ id: "a", cwd: "/one" }, { id: "b", cwd: "/one" }, { id: "c", cwd: "/two" }]);

    expect(result).toMatchObject({ archived: true, archivedSessionIds: ["b", "c", "a"], failures: [] });
    expect(listCalls).toEqual(["/one", "/two"]);
    expect(open).not.toHaveBeenCalled();
    expect(archiveMany).toHaveBeenCalledTimes(1);
    expect(archiveMany.mock.calls[0]?.[0].map((input) => input.sessionId)).toEqual(["b", "c", "a"]);
    expect(notificationStore.catalogSnapshot().sessions).toEqual([]);
    await service.dispose();
  });

  it("bulk archive requires exact listed and archived ids within the requested cwd", async () => {
    const records = [sessionRecord("listed-extended"), sessionRecord("listed"), sessionRecord("listed-only-full")];
    const archivedRecords = ["archived-extended", "archived", "archived-only-full"].map((sessionId) => ({
      sessionId, cwd: "/workspace", archivedAt: "2026-01-02T00:00:00.000Z",
    }));
    const archiveMany = vi.fn((inputs: readonly { sessionId: string; cwd: string }[]) => Promise.resolve(inputs.map((input) => ({
      ...input, archivedAt: "2026-01-03T00:00:00.000Z",
    }))));
    const gateway = sessionGateway(records);
    gateway.list = (cwd) => Promise.resolve(records.filter((record) => record.cwd === cwd));
    const open = vi.spyOn(gateway, "open");
    const service = new PiSessionService(new CapturingSessionEventHub(), {
      agentDir: TEST_AGENT_DIR,
      modelRuntime: testModelRuntime,
      archiveStore: {
        list: () => Promise.resolve(archivedRecords),
        get: () => Promise.resolve(undefined),
        archive: () => Promise.reject(new Error("bulk archive should use archiveMany")),
        archiveMany,
        restore: () => Promise.resolve(),
        isArchived: () => Promise.resolve(false),
      },
      sessionManager: gateway,
      heartbeatIntervalMs: 60_000,
    });
    try {
      const result = await service.archiveMany([
        { id: "listed-only", cwd: "/workspace" },
        { id: "archived-only", cwd: "/workspace" },
        { id: "listed", cwd: "/workspace" },
        { id: "archived", cwd: "/workspace" },
        { id: "listed", cwd: "/other" },
        { id: "archived", cwd: "/other" },
      ]);

      expect(result.archivedSessionIds).toEqual(["archived", "listed"]);
      expect(result.failures).toEqual([
        { sessionId: "listed-only", error: "Session not found" },
        { sessionId: "archived-only", error: "Session not found" },
        { sessionId: "listed", error: "Session not found" },
        { sessionId: "archived", error: "Session not found" },
      ]);
      expect(archiveMany.mock.calls[0]?.[0].map((input) => input.sessionId)).toEqual(["listed"]);
      expect(open).not.toHaveBeenCalled();
    } finally {
      await service.dispose();
    }
  });

  it("bulk archive reports per-session failures without aborting other archives", async () => {
    const busy = fakeRuntime("busy", { isStreaming: true });
    let createCalls = 0;
    const archiveMany = vi.fn((inputs: readonly { sessionId: string; cwd: string }[]) => Promise.resolve(inputs.map((input) => ({ sessionId: input.sessionId, cwd: input.cwd, archivedAt: "2026-01-03T00:00:00.000Z" }))));
    const service = new PiSessionService(new CapturingSessionEventHub(), {
      agentDir: TEST_AGENT_DIR,
      modelRuntime: testModelRuntime,
      createAgentRuntime: () => {
        createCalls += 1;
        return Promise.resolve(busy.runtime);
      },
      archiveStore: {
        list: () => Promise.resolve([]),
        get: () => Promise.resolve(undefined),
        archive: (input) => Promise.resolve({ sessionId: input.sessionId, cwd: input.cwd, archivedAt: "2026-01-03T00:00:00.000Z" }),
        archiveMany,
        restore: () => Promise.resolve(),
        isArchived: () => Promise.resolve(false),
      },
      sessionManager: {
        create: () => fakeSessionManager(),
        list: () => Promise.resolve([sessionRecord("busy"), sessionRecord("ok")]),
        listAll: () => Promise.resolve([]),
        invalidateSessionFile: () => undefined,
        resolveSessionFile: resolveSessionFileFromList(() => Promise.resolve([sessionRecord("busy"), sessionRecord("ok")])),
        open: () => fakeSessionManager(),
      },
      heartbeatIntervalMs: 60_000,
    });

    await service.status(sessionRef("busy"));
    const result = await service.archiveMany([{ id: "busy", cwd: "/workspace" }, { id: "ok", cwd: "/workspace" }, { id: "missing", cwd: "/workspace" }]);

    expect(createCalls).toBe(1);
    expect(busy.calls.abort).toBe(0);
    expect(archiveMany.mock.calls[0]?.[0].map((input) => input.sessionId)).toEqual(["ok"]);
    expect(result.archivedSessionIds).toEqual(["ok"]);
    expect(result.failures).toEqual([
      { sessionId: "busy", error: "Stop current session activity before archiving" },
      { sessionId: "missing", error: "Session not found" },
    ]);
    await service.dispose();
  });

  it("bulk deletes only archived sessions and skips busy active archived runtimes", async () => {
    const busyRecord = { sessionId: "busy-archived", cwd: "/workspace", archivedAt: "2026-01-02T00:00:00.000Z", archivePath: "/archive/busy.jsonl" };
    const idleRecord = { sessionId: "idle-archived", cwd: "/workspace", archivedAt: "2026-01-02T00:00:00.000Z", archivePath: "/archive/idle.jsonl" };
    const busy = fakeRuntime("busy-archived", { isStreaming: true });
    const deleteArchivedMany = vi.fn((sessionIds: readonly string[]) => Promise.resolve([...sessionIds]));
    const service = new PiSessionService(new CapturingSessionEventHub(), {
      agentDir: TEST_AGENT_DIR,
      modelRuntime: testModelRuntime,
      createAgentRuntime: runtimeCreator(busy.runtime),
      archiveStore: {
        list: () => Promise.resolve([busyRecord, idleRecord]),
        get: (sessionId) => Promise.resolve(sessionId === "busy-archived" ? busyRecord : undefined),
        archive: () => { throw new Error("archive should not be called for records that already have archive files"); },
        restore: () => Promise.resolve(),
        isArchived: () => Promise.resolve(false),
        deleteArchived: () => Promise.resolve(),
        deleteArchivedMany,
      },
      sessionManager: {
        create: () => fakeSessionManager(),
        list: () => Promise.resolve([sessionRecord("unarchived")]),
        listAll: () => Promise.resolve([]),
        invalidateSessionFile: () => undefined,
        resolveSessionFile: () => Promise.resolve(undefined),
        open: () => fakeSessionManager(),
      },
      heartbeatIntervalMs: 60_000,
    });

    await service.status(sessionRef("busy-archived"));
    const result = await service.deleteArchivedMany([{ id: "busy-archived", cwd: "/workspace" }, { id: "idle-archived", cwd: "/workspace" }, { id: "unarchived", cwd: "/workspace" }]);

    expect(busy.calls.abort).toBe(0);
    expect(deleteArchivedMany).toHaveBeenCalledWith(["idle-archived"]);
    expect(result.deletedSessionIds).toEqual(["idle-archived"]);
    expect(result.failures).toEqual([
      { sessionId: "busy-archived", error: "Stop current session activity before deleting archived session" },
      { sessionId: "unarchived", error: "Archived session not found" },
    ]);
    await service.dispose();
  });

  it("bulk delete removes records without archive files without re-archiving them", async () => {
    const archiveMany = vi.fn(() => Promise.resolve([]));
    const deleteArchivedMany = vi.fn((sessionIds: readonly string[]) => Promise.resolve([...sessionIds]));
    const listCalls: string[] = [];
    const service = new PiSessionService(new CapturingSessionEventHub(), {
      agentDir: TEST_AGENT_DIR,
      modelRuntime: testModelRuntime,
      archiveStore: {
        list: () => Promise.resolve([
          { sessionId: "legacy-a", cwd: "/workspace", archivedAt: "2026-01-02T00:00:00.000Z" },
          { sessionId: "legacy-b", cwd: "/workspace", archivedAt: "2026-01-02T00:00:00.000Z" },
          { sessionId: "moved", cwd: "/workspace", archivedAt: "2026-01-02T00:00:00.000Z", archivePath: "/archive/moved.jsonl" },
        ]),
        get: () => Promise.resolve(undefined),
        archive: () => { throw new Error("archive should not be called"); },
        archiveMany,
        restore: () => Promise.resolve(),
        isArchived: () => Promise.resolve(false),
        deleteArchived: () => Promise.resolve(),
        deleteArchivedMany,
      },
      sessionManager: {
        create: () => fakeSessionManager(),
        list: (cwd) => {
          listCalls.push(cwd);
          return Promise.resolve([sessionRecord("legacy-a"), sessionRecord("legacy-b"), sessionRecord("unarchived")]);
        },
        listAll: () => Promise.resolve([]),
        invalidateSessionFile: () => undefined,
        resolveSessionFile: () => Promise.resolve(undefined),
        open: () => fakeSessionManager(),
      },
      heartbeatIntervalMs: 60_000,
    });

    const result = await service.deleteArchivedMany([{ id: "legacy-a", cwd: "/workspace" }, { id: "legacy-b", cwd: "/workspace" }, { id: "moved", cwd: "/workspace" }]);

    expect(listCalls).toEqual([]);
    expect(archiveMany).not.toHaveBeenCalled();
    expect(deleteArchivedMany).toHaveBeenCalledWith(["legacy-a", "legacy-b", "moved"]);
    expect(result.deletedSessionIds).toEqual(["legacy-a", "legacy-b", "moved"]);
    expect(result.failures).toEqual([]);
    await service.dispose();
  });

  it("previews session cleanup without mutating and executes a recomputed plan", async () => {
    const archivedInputs: string[] = [];
    const deletedSessionIds: string[] = [];
    let listAllCalls = 0;
    const archived = { sessionId: "archived-old", cwd: "/old-project", archivedAt: "2026-04-01T00:00:00.000Z", archivePath: "/archive/archived-old.jsonl" };
    const otherArchived = { sessionId: "archived-other", cwd: "/other-project", archivedAt: "2026-04-01T00:00:00.000Z", archivePath: "/archive/archived-other.jsonl" };
    const pinnedSessionIds = vi.fn(() => Promise.resolve(["execute-only", "archived-old"]));
    const notificationStore = new SessionNotificationStore({ daemonInstanceId: "daemon-cleanup-test" });
    for (const sessionId of ["execute-only", "archived-old"]) {
      const registration = notificationStore.registerSession(sessionId, "/old-project");
      notificationStore.addNotification(registration.generation, `notice ${sessionId}`, "warning");
    }
    const service = new PiSessionService(new CapturingSessionEventHub(), {
      agentDir: TEST_AGENT_DIR,
      modelRuntime: testModelRuntime,
      notificationStore,
      sessionPins: { pinnedSessionIds },
      now: () => new Date("2026-06-25T00:00:00.000Z"),
      archiveStore: {
        list: () => Promise.resolve([archived, otherArchived]),
        get: () => Promise.resolve(undefined),
        archive: () => Promise.reject(new Error("cleanup should use archiveMany")),
        archiveMany: (inputs) => {
          archivedInputs.push(...inputs.map((input) => input.sessionId));
          return Promise.resolve(inputs.map((input) => ({ sessionId: input.sessionId, cwd: input.cwd, archivedAt: "2026-06-25T00:00:00.000Z" })));
        },
        restore: () => Promise.resolve(),
        isArchived: () => Promise.resolve(false),
        deleteArchived: () => Promise.reject(new Error("cleanup should use deleteArchivedMany")),
        deleteArchivedMany: (sessionIds) => {
          deletedSessionIds.push(...sessionIds);
          return Promise.resolve([...sessionIds]);
        },
      },
      sessionManager: {
        create: () => fakeSessionManager(),
        list: () => Promise.resolve([]),
        listAll: () => {
          listAllCalls += 1;
          return Promise.resolve([
            listAllCalls === 1 ? sessionRecord("preview-only", "/old-project") : sessionRecord("execute-only", "/old-project"),
            listAllCalls === 1 ? sessionRecord("preview-other", "/other-project") : sessionRecord("execute-other", "/other-project"),
            { ...sessionRecord("recent", "/old-project"), modified: new Date("2026-06-24T00:00:00.000Z") },
          ]);
        },
        invalidateSessionFile: () => undefined,
        resolveSessionFile: () => Promise.resolve(undefined),
        open: () => fakeSessionManager(),
      },
      heartbeatIntervalMs: 60_000,
    });

    const preview = await service.cleanupPreview({ thresholds: { archiveIdleDays: 30, deleteArchivedDays: 30 }, projectCwds: ["/old-project"] });
    expect(preview.totals).toEqual({ archiveCount: 1, deleteCount: 1 });
    expect(preview.projects).toEqual([{ cwd: "/old-project", archiveCount: 1, deleteCount: 1 }]);
    expect(archivedInputs).toEqual([]);
    expect(deletedSessionIds).toEqual([]);
    expect(notificationStore.catalogSnapshot().sessions).toHaveLength(2);

    const result = await service.cleanup({ thresholds: { archiveIdleDays: 30, deleteArchivedDays: 30 }, projectCwds: ["/old-project"] });
    expect(result.archivedSessionIds).toEqual(["execute-only"]);
    expect(result.deletedSessionIds).toEqual(["archived-old"]);
    expect(archivedInputs).toEqual(["execute-only"]);
    expect(deletedSessionIds).toEqual(["archived-old"]);
    expect(notificationStore.catalogSnapshot().sessions).toEqual([]);

    const protectedRequest = {
      thresholds: { archiveIdleDays: 30, deleteArchivedDays: 30 },
      projectCwds: ["/old-project"],
      skipPinned: true,
    };
    const protectedPreview = await service.cleanupPreview(protectedRequest);
    const protectedExecution = await service.cleanup(protectedRequest);
    for (const response of [protectedPreview, protectedExecution]) {
      expect(response.totals).toEqual({ archiveCount: 0, deleteCount: 0 });
      expect(response.skippedPinnedSessionIds).toEqual(["archived-old", "execute-only"]);
    }
    expect(pinnedSessionIds).toHaveBeenCalledTimes(2);
    expect(protectedExecution.archivedSessionIds).toEqual([]);
    expect(protectedExecution.deletedSessionIds).toEqual([]);
    expect(archivedInputs).toEqual(["execute-only"]);
    expect(deletedSessionIds).toEqual(["archived-old"]);

    await service.dispose();
  });

  it("fails closed without authoritative pins and resolves fresh pins for every plan", async () => {
    const deps = {
      agentDir: TEST_AGENT_DIR,
      modelRuntime: testModelRuntime,
      sessionManager: sessionGateway([sessionRecord("old")]),
      archiveStore: {
        list: () => Promise.resolve([]), get: () => Promise.resolve(undefined),
        archive: () => Promise.reject(new Error("unexpected archive")),
        restore: () => Promise.resolve(), isArchived: () => Promise.resolve(false),
      },
      now: () => new Date("2026-06-25T00:00:00.000Z"),
    };
    const missing = new PiSessionService(new CapturingSessionEventHub(), deps);
    const request = { thresholds: { archiveIdleDays: 0 }, skipPinned: true };
    await expect(missing.cleanupPreview(request)).rejects.toThrow("pin store is unavailable");
    await expect(missing.cleanup(request)).rejects.toThrow("pin store is unavailable");
    await missing.dispose();
    const pinnedSessionIds = vi.fn()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce(["old"])
      .mockRejectedValueOnce(new Error("pin storage failed"));
    const service = new PiSessionService(new CapturingSessionEventHub(), { ...deps, sessionPins: { pinnedSessionIds } });
    expect((await service.cleanupPreview(request)).totals.archiveCount).toBe(1);
    expect((await service.cleanup(request)).skippedPinnedSessionIds).toEqual(["old"]);
    await expect(service.cleanupPreview(request)).rejects.toThrow("pin storage failed");
    expect(pinnedSessionIds).toHaveBeenCalledTimes(3);
    await service.dispose();
  });

  it("cleanup deletes records without archive files without re-archiving them", async () => {
    const listCalls: string[] = [];
    const archiveMany = vi.fn(() => Promise.resolve([]));
    const deleteArchivedMany = vi.fn((sessionIds: readonly string[]) => Promise.resolve([...sessionIds]));
    const service = new PiSessionService(new CapturingSessionEventHub(), {
      agentDir: TEST_AGENT_DIR,
      modelRuntime: testModelRuntime,
      now: () => new Date("2026-06-25T00:00:00.000Z"),
      archiveStore: {
        list: () => Promise.resolve([
          { sessionId: "legacy-a", cwd: "/old-project", archivedAt: "2026-04-01T00:00:00.000Z" },
          { sessionId: "legacy-b", cwd: "/old-project", archivedAt: "2026-04-01T00:00:00.000Z" },
        ]),
        get: () => Promise.resolve(undefined),
        archive: () => Promise.reject(new Error("cleanup should use archiveMany")),
        archiveMany,
        restore: () => Promise.resolve(),
        isArchived: () => Promise.resolve(false),
        deleteArchived: () => Promise.reject(new Error("cleanup should use deleteArchivedMany")),
        deleteArchivedMany,
      },
      sessionManager: {
        create: () => fakeSessionManager(),
        list: (cwd) => {
          listCalls.push(cwd);
          return Promise.resolve([sessionRecord("legacy-a", cwd), sessionRecord("legacy-b", cwd)]);
        },
        listAll: () => Promise.resolve([]),
        invalidateSessionFile: () => undefined,
        resolveSessionFile: () => Promise.resolve(undefined),
        open: () => fakeSessionManager(),
      },
      heartbeatIntervalMs: 60_000,
    });

    const result = await service.cleanup({ thresholds: { deleteArchivedDays: 30 }, projectCwds: ["/old-project"] });

    expect(listCalls).toEqual([]);
    expect(archiveMany).not.toHaveBeenCalled();
    expect(deleteArchivedMany).toHaveBeenCalledWith(["legacy-a", "legacy-b"]);
    expect(result.deletedSessionIds).toEqual(["legacy-a", "legacy-b"]);

    await service.dispose();
  });

  it.each(["archive", "delete"] as const)("cleanup reserves unloaded identities throughout %s persistence and rejects failures without leaking reservations", async (operation) => {
    const record = { sessionId: "target", cwd: "/workspace", archivedAt: "2026-01-02T00:00:00.000Z" };
    let entered!: () => void;
    const admitted = new Promise<void>((resolve) => { entered = resolve; });
    let fail!: (error: Error) => void;
    const pending = new Promise<never>((_resolve, reject) => { fail = reject; });
    let first = true;
    const persist = () => {
      if (!first) return Promise.resolve();
      first = false;
      entered();
      return pending;
    };
    const open = vi.fn(() => { throw new Error("must not open runtime"); });
    const archiveMany = vi.fn(async (inputs: readonly { sessionId: string; cwd: string }[]) => {
      await persist();
      return inputs.map((input) => ({ ...input, archivedAt: record.archivedAt }));
    });
    const deleteArchivedMany = vi.fn(async (ids: readonly string[]) => { await persist(); return [...ids]; });
    const service = new PiSessionService(new CapturingSessionEventHub(), {
      agentDir: TEST_AGENT_DIR, modelRuntime: testModelRuntime,
      now: () => new Date("2026-06-25T00:00:00.000Z"),
      createAgentRuntime: open,
      sessionManager: sessionGateway(operation === "archive" ? [sessionRecord("target")] : []),
      archiveStore: {
        list: () => Promise.resolve(operation === "delete" ? [record] : []),
        get: () => Promise.resolve(operation === "delete" ? record : undefined),
        archive: () => Promise.reject(new Error("must batch")), archiveMany,
        deleteArchivedMany, restore: () => Promise.resolve(), isArchived: () => Promise.resolve(operation === "delete"),
      },
    });
    const request = { thresholds: { archiveIdleDays: 1, deleteArchivedDays: 1 } };
    const outcome = service.cleanup(request).catch((error: unknown) => error);
    await admitted;
    await expect(service.navigateTree(sessionRef("target"), { targetId: "entry", expectedLeafId: null, summary: { mode: "none" } })).rejects.toThrow("Stop current session activity");
    // Native batches contend with the exact same reservation, even with no runtime.
    const competing = operation === "archive"
      ? await service.archiveMany([sessionRef("target")])
      : await service.deleteArchivedMany([sessionRef("target")]);
    expect(competing.failures).toHaveLength(1);
    expect(competing.failures[0]?.sessionId).toBe("target");
    expect(competing.failures[0]?.error).toContain("Stop current session activity");
    fail(new Error("persistence failed"));
    expect(await outcome).toEqual(new Error("target: persistence failed"));
    const retried = await service.cleanup(request);
    expect(operation === "archive" ? retried.archivedSessionIds : retried.deletedSessionIds).toEqual(["target"]);
    expect(open).not.toHaveBeenCalled();
    expect(operation === "archive" ? archiveMany : deleteArchivedMany).toHaveBeenCalledTimes(2);
    await service.dispose();
  });

  it("cleanup rejects teardown failures, releases reservations, and validates deletion before archiving", async () => {
    const fake = fakeRuntime("target");
    fake.runtime.dispose = () => Promise.reject(new Error("teardown failed"));
    const archiveMany = vi.fn((inputs: readonly { sessionId: string; cwd: string }[]) =>
      Promise.resolve(inputs.map((input) => ({ ...input, archivedAt: "2026-06-25T00:00:00.000Z" }))));
    let includeDelete = true;
    const service = new PiSessionService(new CapturingSessionEventHub(), {
      agentDir: TEST_AGENT_DIR, modelRuntime: testModelRuntime,
      now: () => new Date("2026-06-25T00:00:00.000Z"),
      createAgentRuntime: runtimeCreator(fake.runtime), sessionManager: sessionGateway([sessionRecord("target")]),
      archiveStore: {
        list: () => Promise.resolve(includeDelete ? [{ sessionId: "old-archive", cwd: "/workspace", archivedAt: "2026-01-01T00:00:00.000Z" }] : []),
        get: () => Promise.resolve(undefined), archive: () => Promise.reject(new Error("must batch")), archiveMany,
        restore: () => Promise.resolve(), isArchived: () => Promise.resolve(false),
      },
    });
    await service.status(sessionRef("target"));
    const request = { thresholds: { archiveIdleDays: 1, deleteArchivedDays: 1 } };
    await expect(service.cleanup(request)).rejects.toThrow("does not support deletion");
    expect(service.activeCount()).toBe(1);
    expect(archiveMany).not.toHaveBeenCalled();
    includeDelete = false;
    await expect(service.cleanup(request)).rejects.toThrow("teardown failed");
    expect(archiveMany).not.toHaveBeenCalled();
    expect((await service.cleanup(request)).archivedSessionIds).toEqual(["target"]);
    await service.dispose();
  });

  it.each(["archive", "delete"] as const)("cleanup skips %s candidates becoming busy after planning", async (operation) => {
    const fake = fakeRuntime("late-busy");
    const record = { sessionId: "late-busy", cwd: "/workspace", archivedAt: "2026-01-02T00:00:00.000Z" };
    const archiveMany = vi.fn(() => Promise.resolve([]));
    const deleteArchivedMany = vi.fn(() => Promise.resolve([]));
    const service = new PiSessionService(new CapturingSessionEventHub(), {
      agentDir: TEST_AGENT_DIR, modelRuntime: testModelRuntime,
      createAgentRuntime: runtimeCreator(fake.runtime),
      sessionManager: sessionGateway([sessionRecord("late-busy")]),
      // cleanupPlan reads activity before asking for the current time.
      now: () => { fake.session.isStreaming = true; return new Date("2026-06-25T00:00:00.000Z"); },
      archiveStore: {
        list: () => Promise.resolve(operation === "delete" ? [record] : []), get: () => Promise.resolve(undefined),
        archive: () => Promise.reject(new Error("must batch")), archiveMany, deleteArchivedMany,
        restore: () => Promise.resolve(), isArchived: () => Promise.resolve(false),
      },
    });
    await service.status(sessionRef("late-busy"));
    fake.session.isStreaming = false;
    const result = await service.cleanup({ thresholds: { archiveIdleDays: 1, deleteArchivedDays: 1 } });
    expect(result.skippedBusySessionIds).toEqual(["late-busy"]);
    expect(result.archivedSessionIds).toEqual([]);
    expect(result.deletedSessionIds).toEqual([]);
    expect(archiveMany).not.toHaveBeenCalled();
    expect(deleteArchivedMany).not.toHaveBeenCalled();
    expect(fake.calls.abort).toBe(0);
    await service.dispose();
  });

  it("skips busy active sessions during cleanup execution", async () => {
    const fake = fakeRuntime("busy-open", { isStreaming: true, sessionManager: fakeSessionManager("/old-project"), sessionFile: "/sessions/busy-open.jsonl" });
    const archivedInputs: string[] = [];
    const service = new PiSessionService(new CapturingSessionEventHub(), {
      agentDir: TEST_AGENT_DIR,
      modelRuntime: testModelRuntime,
      now: () => new Date("2026-06-25T00:00:00.000Z"),
      createAgentRuntime: runtimeCreator(fake.runtime),
      archiveStore: {
        list: () => Promise.resolve([]),
        get: () => Promise.resolve(undefined),
        archive: (input) => {
          archivedInputs.push(input.sessionId);
          return Promise.resolve({ sessionId: input.sessionId, cwd: input.cwd, archivedAt: "2026-06-25T00:00:00.000Z" });
        },
        restore: () => Promise.resolve(),
        isArchived: () => Promise.resolve(false),
      },
      sessionManager: {
        create: () => fakeSessionManager("/old-project"),
        list: () => Promise.resolve([sessionRecord("busy-open", "/old-project")]),
        listAll: () => Promise.resolve([sessionRecord("busy-open", "/old-project")]),
        invalidateSessionFile: () => undefined,
        resolveSessionFile: resolveSessionFileFromList(() => Promise.resolve([sessionRecord("busy-open", "/old-project")])),
        open: () => fakeSessionManager("/old-project"),
      },
      heartbeatIntervalMs: 60_000,
    });

    await service.status(sessionRef("busy-open", "/old-project"));
    const result = await service.cleanup({ thresholds: { archiveIdleDays: 1 } });

    expect(result.archivedSessionIds).toEqual([]);
    expect(result.skippedBusySessionIds).toEqual(["busy-open"]);
    expect(archivedInputs).toEqual([]);
    expect(fake.calls.abort).toBe(0);

    await service.dispose();
  });

});

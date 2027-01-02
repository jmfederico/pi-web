import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PiSessionService } from "./piSessionService.js";
import { SessionArchiveStore } from "./sessionArchiveStore.js";
import { createPiSessionManagerGateway } from "./piSessionManagerGateway.js";
import { CapturingSessionEventHub, emptyArchiveStore, fakeRuntime, fakeSessionManager, runtimeCreator, sessionRef, testModelRuntime } from "./piSessionService.testSupport.js";

const TEST_AGENT_DIR = "/tmp/pi-web-test-agent";
const LISTING_CWD = "/srv/dev/pi-web";

let tempDir: string;

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), "pi-web-listing-freshness-test-"));
});

afterEach(async () => {
  await rm(tempDir, { recursive: true, force: true });
});

describe("PiSessionService listing of replaced session files", () => {
  it("lists and opens the session that replaced a listed path instead of serving the stale one", async () => {
    // The summary scanner memoizes listings per path but notices identity
    // replacements. If a warm listing kept serving the old entry for a
    // replaced path, the replacement would appear in the listing but stay
    // permanently unopenable ("Session not found").
    const sessionDir = join(tempDir, "replace-sessions");
    await mkdir(sessionDir, { recursive: true });
    const message = (id: string, role: string, text: string) =>
      JSON.stringify({ type: "message", id, parentId: "root", timestamp: "2026-01-01T00:01:00.000Z", message: { role, content: [{ type: "text", text }] } });
    const header = (id: string, sessionCwd: string) =>
      JSON.stringify({ type: "session", version: 3, id, timestamp: "2026-01-01T00:00:00.000Z", cwd: sessionCwd });
    const originalPath = join(sessionDir, "2026-01-01T00-00-00-000Z_original-id.jsonl");
    await writeFile(originalPath, `${header("original-id", LISTING_CWD)}\n${message("m1", "user", "original transcript")}\n`, "utf8");

    const realGateway = createPiSessionManagerGateway({
      agentDir: TEST_AGENT_DIR,
      env: { PI_CODING_AGENT_SESSION_DIR: sessionDir },
    });
    const replacementRuntime = fakeRuntime("replacement-id", {
      sessionManager: fakeSessionManager(LISTING_CWD, {
        getSessionId: () => "replacement-id",
        getBranch: () => [{ type: "message", id: "r1", parentId: null, timestamp: "2026-01-02T00:00:00.000Z", message: { role: "user", content: "replacement transcript" } }],
      }),
    });
    const service = new PiSessionService(new CapturingSessionEventHub(), {
      agentDir: TEST_AGENT_DIR,
      modelRuntime: testModelRuntime,
      createAgentRuntime: runtimeCreator(replacementRuntime.runtime),
      archiveStore: emptyArchiveStore(),
      sessionManager: {
        create: () => fakeSessionManager(),
        list: (refCwd: string) => realGateway.list(refCwd),
        listAll: () => realGateway.listAll(),
        resolveSessionFile: (refCwd: string, sessionId: string) => realGateway.resolveSessionFile(refCwd, sessionId),
        invalidateSessionFile: (sessionFile: string) => {
          realGateway.invalidateSessionFile(sessionFile);
        },
        open: () => fakeSessionManager(LISTING_CWD, { getSessionId: () => "replacement-id" }),
      },
      heartbeatIntervalMs: 60_000,
    });

    const cold = await service.list(LISTING_CWD);
    expect(cold.map((session) => session.id)).toEqual(["original-id"]);

    // Atomic replacement: a new file is renamed over the cached path.
    const replacementFile = join(sessionDir, "2026-01-02T00-00-00-000Z_replacement-id.jsonl");
    await writeFile(replacementFile, `${header("replacement-id", LISTING_CWD)}\n${message("r1", "user", "replacement transcript")}\n`, "utf8");
    await rename(replacementFile, originalPath);

    const warm = await service.list(LISTING_CWD);
    expect(warm.map((session) => session.id)).toEqual(["replacement-id"]);

    // The open path must agree with the listing...
    const page = await service.messages(sessionRef("replacement-id", LISTING_CWD));
    expect(page.messages).toEqual([{ role: "user", content: "replacement transcript", entryId: "r1" }]);
    // ...and the replaced session is really gone.
    await expect(service.messages(sessionRef("original-id", LISTING_CWD))).rejects.toThrow("Session not found");
    await service.dispose();
  });
});

it.each(["together", "parent first"])("retains only verified relationships through archive and restore (%s)", async (order) => {
  const sessionDir = join(tempDir, "sessions");
  await mkdir(sessionDir);
  const parent = join(sessionDir, "parent.jsonl");
  const child = join(sessionDir, "child.jsonl");
  const header = { type: "session", version: 3, timestamp: "2026-01-01T00:00:00.000Z", cwd: LISTING_CWD };
  const link = { spawnedBySessionId: "parent", spawnedSessionId: "child" };
  const save = (path: string, session: object, entry: object) => writeFile(path,
    [session, entry, { type: "message", message: { role: "user", content: "hello" } }].map((row) => JSON.stringify(row)).join("\n") + "\n");
  await save(parent, { ...header, id: "parent" }, { type: "custom", customType: "pi-web.subsession.link", data: { ...link, spawnedSessionFile: child } });
  const marker = { type: "custom", customType: "pi-web.subsession.spawned", data: link };
  await save(child, { ...header, id: "child", parentSession: parent }, marker);
  await save(join(sessionDir, "fork.jsonl"), { ...header, id: "fork", parentSession: parent }, marker);
  const service = new PiSessionService(new CapturingSessionEventHub(), {
    agentDir: TEST_AGENT_DIR, modelRuntime: testModelRuntime,
    sessionManager: createPiSessionManagerGateway({ agentDir: TEST_AGENT_DIR, env: { PI_CODING_AGENT_SESSION_DIR: sessionDir } }),
    archiveStore: new SessionArchiveStore(join(tempDir, "index.json"), join(tempDir, "archive")),
  });
  const relationship = { id: "child", hasParent: true, parentSessionId: "parent", agentSubsession: true };
  const list = (archived: boolean) => service.listCatalogSessions(LISTING_CWD, undefined, archived);
  try {
    expect(await list(false)).toContainEqual(expect.objectContaining(relationship));
    const ids = ["parent", "child", "fork"];
    for (const group of order === "together" ? [ids] : [["parent"], ["child", "fork"]]) {
      const result = await service.archiveMany(group.map((id) => ({ id, cwd: LISTING_CWD })));
      expect(result.failures).toEqual([]);
    }
    expect(await list(false)).toEqual([]);
    const archived = await list(true);
    expect(archived).toContainEqual(expect.objectContaining(relationship));
    expect(archived.find((row) => row.id === "fork")).toMatchObject({ parentSessionId: "parent", agentSubsession: false });
    expect((await service.list(LISTING_CWD)).find((row) => row.id === "child")?.agentSubsession).toBe(true);
    expect(await service.list(LISTING_CWD, { archived: false })).toEqual([]);
    expect(await service.list(LISTING_CWD, { archived: false, includeSessionId: "child" })).toEqual([
      expect.objectContaining({ id: "child", archived: true, agentSubsession: true }),
    ]);
    await service.restore(sessionRef("child", LISTING_CWD));
    await service.restore(sessionRef("fork", LISTING_CWD));
    const restored = await list(false);
    expect(restored.find((row) => row.id === "child")).toMatchObject({ hasParent: true, agentSubsession: true });
    expect(restored.find((row) => row.id === "fork")).toMatchObject({ hasParent: true, agentSubsession: false });
    expect((await service.list(LISTING_CWD, { archived: false })).find((row) => row.id === "child")?.agentSubsession).toBe(true);
    await service.restore(sessionRef("parent", LISTING_CWD));
    expect(await list(true)).toEqual([]);
    expect(await list(false)).toContainEqual(expect.objectContaining(relationship));
  } finally {
    await service.dispose();
  }
});

describe("PiSessionService.detachParent summary memo", () => {
  it("invalidates the gateway summary memo so warm listings re-read the rewritten header", async () => {
    // The gateway keeps one memoized scanner for its lifetime. Detach rewrites
    // the header in place, keeping the inode, so the memo's identity + size
    // key cannot see the change whenever the rewritten file happens to be the
    // size the memo recorded (a concurrent append can make the shrunk header
    // net out). Detach must therefore invalidate the entry explicitly, and
    // the warm listing must show the cleared parent. This test lists through
    // the real gateway/scanner path on purpose: fakes cannot see the memo.
    const invalidated: string[] = [];
    const sessionDir = join(tempDir, "detach-sessions");
    await mkdir(sessionDir, { recursive: true });
    const parentPath = join(sessionDir, "parent.jsonl");
    await writeFile(parentPath, `${JSON.stringify({ type: "session", version: 3, id: "parent", timestamp: "2026-01-01T00:00:00.000Z", cwd: LISTING_CWD })}\n`, "utf8");
    const childPath = join(sessionDir, "child.jsonl");
    await writeFile(parentPath, `${JSON.stringify({ type: "session", version: 3, id: "parent", timestamp: "2026-01-01T00:00:00.000Z", cwd: LISTING_CWD })}\n${JSON.stringify({ type: "custom", customType: "pi-web.subsession.link", data: { spawnedBySessionId: "parent", spawnedSessionId: "child", spawnedSessionFile: childPath } })}\n`, "utf8");
    const message = (id: string, role: string, text: string) =>
      JSON.stringify({ type: "message", id, parentId: "root", timestamp: "2026-01-01T00:01:00.000Z", message: { role, content: [{ type: "text", text }] } });
    await writeFile(childPath, [
      JSON.stringify({ type: "session", version: 3, id: "child", timestamp: "2026-01-01T00:00:00.000Z", cwd: LISTING_CWD, parentSession: parentPath }),
      JSON.stringify({ type: "custom", customType: "pi-web.subsession.spawned", data: { spawnedBySessionId: "parent", spawnedSessionId: "child" } }),
      message("m1", "user", "hello"),
      message("m2", "assistant", "hi there"),
    ].join("\n") + "\n", "utf8");

    const realGateway = createPiSessionManagerGateway({
      agentDir: TEST_AGENT_DIR,
      env: { PI_CODING_AGENT_SESSION_DIR: sessionDir },
    });
    const child = fakeRuntime("child", { sessionFile: childPath });
    const service = new PiSessionService(new CapturingSessionEventHub(), {
      agentDir: TEST_AGENT_DIR,
      modelRuntime: testModelRuntime,
      createAgentRuntime: runtimeCreator(child.runtime),
      archiveStore: emptyArchiveStore(),
      sessionManager: {
        create: () => fakeSessionManager(),
        list: (refCwd: string) => realGateway.list(refCwd),
        listAll: () => realGateway.listAll(),
        resolveSessionFile: (refCwd: string, sessionId: string) => realGateway.resolveSessionFile(refCwd, sessionId),
        invalidateSessionFile: (sessionFile: string) => {
          invalidated.push(sessionFile);
          realGateway.invalidateSessionFile(sessionFile);
        },
        open: () => fakeSessionManager(LISTING_CWD, { getSessionId: () => "child" }),
      },
      heartbeatIntervalMs: 60_000,
    });

    const before = await service.list(LISTING_CWD);
    expect(before.find((session) => session.id === "child")).toMatchObject({ id: "child", messageCount: 2, parentSessionPath: parentPath, agentSubsession: true });

    await service.detachParent(sessionRef("child", LISTING_CWD));

    // The rewritten file's own path is dropped from the memo — the only
    // signal an identity + size key cannot derive for itself.
    expect(invalidated).toContain(childPath);

    const after = await service.list(LISTING_CWD);
    const detached = after.find((session) => session.id === "child");
    expect(detached).toMatchObject({ id: "child", messageCount: 2 });
    expect(detached).not.toHaveProperty("parentSessionPath");
    expect(detached).not.toHaveProperty("agentSubsession");
    await service.dispose();
  });
});

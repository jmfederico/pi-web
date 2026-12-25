import { appendFile, link, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { checkPacket, digest, moveDraftPacket, RelayPacketTransferError, saveCharterReview, startDispatchedPacket } from "./packet.js";
import { reviewRelayDraft } from "./relayApproval.js";

vi.mock("node:fs/promises", { spy: true });

let cwd: string;
let directory: string;
beforeEach(async () => {
  cwd = await mkdtemp(join(tmpdir(), "relay-packet-"));
  directory = join(cwd, ".pi-web", "relays", "test");
  await mkdir(directory, { recursive: true });
  await Promise.all(["status.md", "log.md", "charter.md"].map((name) => writeFile(join(directory, name), "Original")));
});
afterEach(async () => {
  vi.mocked(rename).mockReset();
  vi.mocked(link).mockReset();
  await rm(cwd, { recursive: true, force: true });
});

it("keeps starts and checkpoints in one session and preserves the accepted baton", async () => {
  const prior = await checkPacket(cwd, "test", "owner");
  await expect(checkPacket(cwd, "test", "other")).rejects.toThrow("another session");
  await writeFile(join(directory, "status.md"), "Ready for review");
  await appendFile(join(directory, "log.md"), "\nLeg one");
  await expect(checkPacket(cwd, "test", "other", { previous: prior, handoff: true })).rejects.toThrow("another session");
  const saved = await checkPacket(cwd, "test", "owner", { previous: prior, handoff: true });
  if (saved.handoff === undefined) throw new Error("Missing handoff");
  await writeFile(join(directory, "status.md"), "Later edit");
  const baton = await readFile(join(directory, saved.handoff), "utf8");
  expect(baton).toContain("Ready for review");
  expect(baton).toContain("Original");
});

it("cleans up an interrupted claim so another session can start", async () => {
  const before = await readdir(directory);
  await expect(checkPacket(cwd, "test", "cancelled", { signal: AbortSignal.abort() })).rejects.toThrow();
  expect(await readdir(directory)).toEqual(before);
  await checkPacket(cwd, "test", "owner");
});

it("does not save a review copy for a packet owned by another session", async () => {
  await checkPacket(cwd, "test", "owner");
  const before = await readdir(directory);
  await expect(reviewRelayDraft(cwd, "test", "other")).rejects.toThrow("belongs to another session");
  expect(await readdir(directory)).toEqual(before);
});

it("rejects moving an already claimed packet and keeps the owner at the source", async () => {
  const destination = join(cwd, "destination");
  await mkdir(destination);
  await checkPacket(cwd, "test", "owner");

  await expect(moveDraftPacket(directory, destination, digest("Original"))).rejects.toThrow("already claimed");
  await expect(checkPacket(cwd, "test", "owner")).resolves.toBeDefined();
  expect(await readdir(destination)).toEqual([]);
});

it("releases the source reservation if moving the packet fails", async () => {
  const destination = join(cwd, "missing-parent", "destination");
  await expect(moveDraftPacket(directory, destination, digest("Original"))).rejects.toMatchObject({ code: "ENOENT" });
  await expect(checkPacket(cwd, "test", "owner")).resolves.toBeDefined();
});

it("transfers an approved draft and lets the destination session claim it", async () => {
  const target = join(cwd, "worktree");
  const destination = join(target, ".pi-web", "relays", "test");
  await mkdir(destination, { recursive: true });
  await saveCharterReview(directory, "Original");
  const fs = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
  vi.mocked(rename).mockImplementationOnce(async (from, to) => {
    await appendFile(join(directory, "log.md"), "\nSaved just before retirement");
    await fs.rename(from, to);
  });

  await moveDraftPacket(directory, destination, digest("Original"));

  expect(await readdir(join(cwd, ".pi-web", "relays"))).toEqual([]);
  await expect(startDispatchedPacket(target, "test", "destination", digest("Original"))).resolves.toBeDefined();
  expect(await readFile(join(destination, "log.md"), "utf8")).toMatch(/^Original\nSaved just before retirement\n/);
});

it("restores the original draft if publishing the staged packet fails", async () => {
  const destination = join(cwd, "destination");
  await mkdir(destination);
  await saveCharterReview(directory, "Original");
  const fs = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
  vi.mocked(rename).mockImplementation((from, to) => to === destination ? Promise.reject(new Error("Destination unavailable")) : fs.rename(from, to));

  await expect(moveDraftPacket(directory, destination, digest("Original"))).rejects.toThrow("Destination unavailable");

  expect(await readdir(destination)).toEqual([]);
  expect(await readdir(cwd)).not.toContainEqual(expect.stringMatching(/^\.transfer-/));
  await expect(checkPacket(cwd, "test", "owner")).resolves.toBeDefined();
});

it.each(["empty", "claimed"])("does not restore the retired draft over a %s successor", async (successor) => {
  const destination = join(cwd, "destination");
  await mkdir(destination);
  await saveCharterReview(directory, "Original");
  const fs = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
  vi.mocked(rename).mockImplementation(async (from, to) => {
    if (to !== destination) return fs.rename(from, to);
    await mkdir(directory);
    if (successor === "claimed") {
      for (const name of ["charter.md", "status.md", "log.md"]) await writeFile(join(directory, name), "Successor");
      await checkPacket(cwd, "test", "successor");
    }
    throw new Error("Destination unavailable");
  });

  const failure: unknown = await moveDraftPacket(directory, destination, digest("Original")).catch((error: unknown) => error);

  if (!(failure instanceof RelayPacketTransferError)) throw new Error("Missing recovery location", { cause: failure });
  expect(failure.packetLocation.startsWith(directory + ".transfer-")).toBe(true);
  expect(await readFile(join(failure.packetLocation, "charter.md"), "utf8")).toBe("Original");
  await expect(readFile(join(failure.packetLocation, ".session"))).rejects.toMatchObject({ code: "ENOENT" });
  if (successor === "claimed") await expect(checkPacket(cwd, "test", "unrelated")).rejects.toThrow("belongs to another session");
  else expect(await readdir(directory)).toEqual([]);
});

it("restores the original when the destination cannot create a session claim", async () => {
  const destination = join(cwd, "worktree", "destination");
  await mkdir(destination, { recursive: true });
  await saveCharterReview(directory, "Original");
  const fs = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
  vi.mocked(link).mockImplementation((from, to) => String(to).startsWith(join(cwd, "worktree") + sep)
    ? Promise.reject(new Error("Hard links unavailable")) : fs.link(from, to));

  await expect(moveDraftPacket(directory, destination, digest("Original"))).rejects.toThrow("Hard links unavailable");

  expect(await readdir(destination)).toEqual([]);
  await expect(checkPacket(cwd, "test", "owner")).resolves.toBeDefined();
});

it("keeps the original draft if its charter no longer matches the approval", async () => {
  const destination = join(cwd, "destination");
  await mkdir(destination);
  await saveCharterReview(directory, "Original");
  await writeFile(join(directory, "charter.md"), "Changed charter");

  await expect(moveDraftPacket(directory, destination, digest("Original"))).rejects.toThrow("charter changed after approval");

  expect(await readdir(destination)).toEqual([]);
  expect(await readFile(join(directory, "charter.md"), "utf8")).toBe("Changed charter");
  await expect(readFile(join(directory, ".session"))).rejects.toMatchObject({ code: "ENOENT" });
});

it("leaves a dispatched draft unclaimed when there is no room to record approval", async () => {
  const fullLog = "x".repeat(256 * 1024);
  await writeFile(join(directory, "log.md"), fullLog);
  await expect(startDispatchedPacket(cwd, "test", "owner", digest("Original"))).rejects.toThrow("no room to record the approval");
  await expect(readFile(join(directory, ".session"))).rejects.toMatchObject({ code: "ENOENT" });
  expect(await readFile(join(directory, "status.md"), "utf8")).toBe("Original");
  expect(await readFile(join(directory, "log.md"), "utf8")).toBe(fullLog);
});

it("rejects an oversized log before activation", async () => {
  await writeFile(join(directory, "log.md"), "x".repeat(256 * 1024 + 1));
  await expect(checkPacket(cwd, "test", "owner")).rejects.toThrow("size limit");
});

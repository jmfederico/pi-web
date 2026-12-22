import { appendFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { checkPacket, digest, moveDraftPacket, startDispatchedPacket } from "./packet.js";
import { reviewRelayDraft } from "./relayApproval.js";

let cwd: string;
let directory: string;
beforeEach(async () => {
  cwd = await mkdtemp(join(tmpdir(), "relay-packet-"));
  directory = join(cwd, ".pi-web", "relays", "test");
  await mkdir(directory, { recursive: true });
  await Promise.all(["status.md", "log.md", "charter.md"].map((name) => writeFile(join(directory, name), "Original")));
});
afterEach(() => rm(cwd, { recursive: true, force: true }));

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

  await expect(moveDraftPacket(directory, destination)).rejects.toThrow("already claimed");
  await expect(checkPacket(cwd, "test", "owner")).resolves.toBeDefined();
  expect(await readdir(destination)).toEqual([]);
});

it("releases the source reservation if moving the packet fails", async () => {
  const destination = join(cwd, "missing-parent", "destination");
  await expect(moveDraftPacket(directory, destination)).rejects.toMatchObject({ code: "ENOENT" });
  await expect(checkPacket(cwd, "test", "owner")).resolves.toBeDefined();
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

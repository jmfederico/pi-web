import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { cp, link, lstat, mkdir, mkdtemp, open, realpath, rename, rm, rmdir, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";

export const validName = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
const documentLimit = 256 * 1024;

export interface Snapshot {
  status: string;
  logLength: number;
  logHash: string;
  handoff?: string;
}

export function digest(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

async function document(path: string, limit = documentLimit): Promise<string> {
  if (await realpath(path) !== path) throw new Error("Expected a file inside the Relay packet: " + path);
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size > limit) throw new Error("Expected a regular file within the Relay size limit: " + path);
    // Bound the read even if the file grows after stat.
    const buffer = Buffer.alloc(limit + 1);
    let length = 0;
    while (length <= limit) {
      const { bytesRead } = await file.read(buffer, length, buffer.length - length, length);
      if (bytesRead === 0) break;
      length += bytesRead;
    }
    if (length > limit) throw new Error("Relay size limit exceeded: " + path);
    const text = buffer.toString("utf8", 0, length);
    if (!text.trim()) throw new Error(path + " is empty.");
    return text;
  } finally {
    await file.close();
  }
}

// Publish only complete files, including those read concurrently by the panel.
async function saveDocument(path: string, content: string, publish: (temporary: string) => Promise<void>, signal?: AbortSignal): Promise<void> {
  const temporary = path + "." + randomUUID() + ".tmp";
  const file = await open(temporary, "wx", 0o600);
  try {
    try {
      await file.writeFile(content, { signal });
    } finally {
      await file.close();
    }
    signal?.throwIfAborted();
    await publish(temporary);
  } finally {
    try {
      await unlink(temporary);
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) {
        console.warn("[relays-beta] Could not remove temporary packet file:", temporary, error);
      }
    }
  }
}

// Linking within the packet never replaces an existing claim or saved copy.
async function saveOnce(path: string, content: string, conflict: string, signal?: AbortSignal): Promise<void> {
  await saveDocument(path, content, async (temporary) => {
    try {
      await link(temporary, path);
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
      if (await document(path, Buffer.byteLength(content)) !== content) throw new Error(conflict, { cause: error });
    }
  }, signal);
}

async function readPacket(cwd: string, name: string) {
  if (!validName.test(name)) throw new Error("Use a short Relay name with letters, digits, underscores or hyphens.");
  const directory = join(await realpath(cwd), ".pi-web", "relays", name);
  const [status, log, charter] = await Promise.all([
    document(join(directory, "status.md")), document(join(directory, "log.md")), document(join(directory, "charter.md")),
  ]);
  return { directory, status, log, charter };
}

async function readReviewableDraft(cwd: string, name: string, sessionId?: string): Promise<{ directory: string; charter: string }> {
  const { directory, charter } = await readPacket(cwd, name);
  const claimPath = join(directory, ".session");
  try {
    await lstat(claimPath);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return { directory, charter };
    throw error;
  }
  if (sessionId === undefined) throw new Error("This packet already belongs to a session. Only an unclaimed draft can move to a new worktree.");
  if (await document(claimPath, 64) !== digest(sessionId)) throw new Error("This packet belongs to another session or a dispatch is in progress.");
  return { directory, charter };
}

export function readDraft(cwd: string, name: string): Promise<{ directory: string; charter: string }> {
  return readReviewableDraft(cwd, name);
}

/** An interrupted in-place start can leave a claim in the original session. */
export function readInPlaceDraft(cwd: string, name: string, sessionId: string): Promise<{ directory: string; charter: string }> {
  return readReviewableDraft(cwd, name, sessionId);
}

export function charterReviewFile(charterHash: string): string {
  return `.review-${charterHash}.md`;
}

export function saveCharterReview(directory: string, charter: string, signal?: AbortSignal): Promise<void> {
  return saveOnce(join(directory, charterReviewFile(digest(charter))), charter, "The saved charter for review has changed.", signal);
}

export async function verifyCharterReview(directory: string, charterHash: string): Promise<void> {
  const path = join(directory, charterReviewFile(charterHash));
  if (digest(await document(path)) !== charterHash) throw new Error("The saved charter for review has changed.");
}

function claimPacket(directory: string, sessionId: string, signal?: AbortSignal): Promise<void> {
  return saveOnce(join(directory, ".session"), digest(sessionId), "This packet belongs to another session or a dispatch is in progress. Resume there or choose a new Relay name.", signal);
}

async function removeTransferDirectory(path: string): Promise<void> {
  try { await rm(path, { recursive: true, force: true }); }
  catch (error) { console.warn("[relays-beta] Could not clean up Relay packet transfer:", path, error); }
}

async function restoreRetiredDraft(retired: string, source: string): Promise<void> {
  // Refuse to replace another draft, even if its creator hasn't written files yet.
  await mkdir(source);
  try { await rename(retired, source); }
  catch (error) {
    try { await rmdir(source); }
    catch (cleanupError) { console.warn("[relays-beta] Could not release restore directory:", source, cleanupError); }
    throw error;
  }
}

export class RelayPacketTransferError extends Error {
  constructor(readonly packetLocation: string, transferError: unknown, restoreError: unknown) {
    super(`Could not restore the original draft after transfer failed (${String(transferError)}). Restore it from the reported packet path.`, { cause: restoreError });
  }
}

/** Use the same exclusive claim as normal starts so neither can pass the other. */
export async function moveDraftPacket(source: string, destination: string, charterHash: string, signal?: AbortSignal): Promise<void> {
  // Distinct from a session digest; the same length keeps conflict reads bounded.
  const reservation = `!${digest(randomUUID()).slice(1)}`;
  await saveOnce(join(source, ".session"), reservation, "The Relay draft is already claimed or being dispatched.", signal);
  let location = source;
  let stagingDirectory: string | undefined;
  try {
    stagingDirectory = await mkdtemp(join(dirname(destination), ".transfer-"));
    const staged = join(stagingDirectory, "packet");
    const retired = source + ".transfer-" + randomUUID();
    signal?.throwIfAborted();
    // Take the draft out of its editable path before copying, so edits saved
    // there up to this point travel with it. Keep the original until publication.
    await rename(source, retired);
    location = retired;
    try {
      const retiredClaim = join(retired, ".session");
      await cp(retired, staged, {
        recursive: true, verbatimSymlinks: true, force: false, errorOnExist: true,
        filter: (entry) => { signal?.throwIfAborted(); return entry !== retiredClaim; },
      });
      // Make the destination reservation the same way a session will claim the
      // packet. If the mount doesn't support claims, restore the original now.
      await saveOnce(join(staged, ".session"), reservation, "The staged Relay packet is already claimed.", signal);
      const [charter] = await Promise.all([
        document(join(staged, "charter.md")), document(join(staged, "log.md")), document(join(staged, "status.md")),
        verifyCharterReview(staged, charterHash),
      ]);
      if (digest(charter) !== charterHash) throw new Error("The Relay charter changed after approval.");
      signal?.throwIfAborted();
      await rename(staged, destination);
      location = destination;
    } catch (error) {
      try {
        await restoreRetiredDraft(retired, source);
        location = source;
      } catch (restoreError) {
        throw new RelayPacketTransferError(retired, error, restoreError);
      }
      throw error;
    }
    await removeTransferDirectory(retired);
  } finally {
    if (stagingDirectory !== undefined) await removeTransferDirectory(stagingDirectory);
    try {
      const claim = join(location, ".session");
      if (await document(claim, 64) === reservation) await unlink(claim);
    } catch (error) {
      // Report the cleanup failure without hiding where the packet ended up.
      console.warn("[relays-beta] Could not release packet reservation:", location, error);
    }
  }
}

function snapshotOf(status: string, log: string): Snapshot {
  return { status: digest(status.trim()), logLength: log.length, logHash: digest(log) };
}

export async function startDispatchedPacket(cwd: string, name: string, sessionId: string, approvedCharterHash: string, signal?: AbortSignal): Promise<Snapshot> {
  const { directory, log, charter } = await readPacket(cwd, name);
  if (digest(charter) !== approvedCharterHash) throw new Error("The Relay charter changed after approval.");
  const nextLog = log + "\n\n- Leg 1: Worktree dispatch approved; packet assigned to session `" + sessionId + "`.\n";
  if (Buffer.byteLength(nextLog) > documentLimit) throw new Error("Relay size limit exceeded: log.md has no room to record the approval.");
  const status = "# Status\n\n**Active — Leg 1.** The Relay started in this worktree.\n";
  await claimPacket(directory, sessionId, signal);
  // Publish Active last; if the status save fails, the log still records only approval and assignment.
  const logPath = join(directory, "log.md");
  const statusPath = join(directory, "status.md");
  await saveDocument(logPath, nextLog, (temporary) => rename(temporary, logPath), signal);
  await saveDocument(statusPath, status, (temporary) => rename(temporary, statusPath), signal);
  return snapshotOf(status, nextLog);
}

/** Keep the packet with its session across pauses, restarts and context replacements. */
export async function checkPacket(cwd: string, name: string, sessionId: string, options: {
  previous?: Snapshot; handoff?: boolean; signal?: AbortSignal | undefined; approvedCharterHash?: string | undefined;
} = {}): Promise<Snapshot> {
  const { previous, handoff, signal, approvedCharterHash } = options;
  const { directory, status, log, charter } = await readPacket(cwd, name);
  if (approvedCharterHash !== undefined && digest(charter) !== approvedCharterHash) throw new Error("The Relay charter changed after approval.");
  await claimPacket(directory, sessionId, signal);
  const snapshot = snapshotOf(status, log);
  if (previous) {
    if (previous.status === snapshot.status) throw new Error("Update status.md before ending the leg.");
    if (digest(log.slice(0, previous.logLength)) !== previous.logHash || !log.slice(previous.logLength).trim()) {
      throw new Error("Preserve log.md and append a new leg entry.");
    }
  }
  if (handoff === true) {
    const saved = "# charter.md\n\n" + charter + "\n\n# status.md\n\n" + status;
    snapshot.handoff = ".handoff-" + digest(saved) + ".md";
    await saveOnce(join(directory, snapshot.handoff), saved, "The saved handoff has changed.", signal);
  }
  return snapshot;
}

import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { link, open, realpath, unlink } from "node:fs/promises";
import { join } from "node:path";

export const validName = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
const documentLimit = 256 * 1024;

export interface Snapshot {
  status: string;
  logLength: number;
  logHash: string;
  handoff?: string;
}

function digest(text: string): string {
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

// Publish only complete files. Linking within the packet never replaces an existing claim.
async function saveOnce(path: string, content: string, conflict: string, signal?: AbortSignal): Promise<void> {
  const temporary = path + "." + randomUUID() + ".tmp";
  const file = await open(temporary, "wx", 0o600);
  try {
    try {
      await file.writeFile(content, { signal });
    } finally {
      await file.close();
    }
    signal?.throwIfAborted();
    try {
      await link(temporary, path);
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
      if (await document(path, Buffer.byteLength(content)) !== content) throw new Error(conflict, { cause: error });
    }
  } finally {
    try {
      await unlink(temporary);
    } catch (error) {
      console.warn("[relays-beta] Could not remove temporary packet file:", temporary, error);
    }
  }
}

/** Keep the packet with its session across pauses, restarts and context replacements. */
export async function checkPacket(cwd: string, name: string, sessionId: string, options: { previous?: Snapshot; handoff?: boolean; signal?: AbortSignal | undefined } = {}): Promise<Snapshot> {
  const { previous, handoff, signal } = options;
  if (!validName.test(name)) throw new Error("Use a short Relay name with letters, digits, underscores or hyphens.");
  const directory = join(await realpath(cwd), ".pi-web", "relays", name);
  const [status, log, charter] = await Promise.all([
    document(join(directory, "status.md")), document(join(directory, "log.md")), document(join(directory, "charter.md")),
  ]);
  await saveOnce(join(directory, ".session"), digest(sessionId), "This packet belongs to another session. Resume there or choose a new Relay name.", signal);
  const snapshot: Snapshot = { status: digest(status.trim()), logLength: log.length, logHash: digest(log) };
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

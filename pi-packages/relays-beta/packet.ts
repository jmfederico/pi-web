import { createHash } from "node:crypto";
import { readFile, realpath, stat } from "node:fs/promises";
import { join } from "node:path";

export const validName = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;

export interface Snapshot {
  status: string;
  logLength: number;
  logHash: string;
}

function digest(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/** Confirm that the baton changed and the previous log survived before dropping context. */
export async function checkPacket(cwd: string, name: string, previous?: Snapshot): Promise<Snapshot> {
  if (!validName.test(name)) throw new Error("Use a short Relay name with letters, digits, underscores or hyphens.");
  const directory = join(await realpath(cwd), ".pi-web", "relays", name);
  async function document(file: string): Promise<string> {
    const path = join(directory, file);
    if (await realpath(path) !== path || !(await stat(path)).isFile()) {
      throw new Error("Expected a regular file inside the Relay packet: " + file);
    }
    const text = await readFile(path, "utf8");
    if (!text.trim()) throw new Error(file + " is empty.");
    return text;
  }
  const [status, log] = await Promise.all([document("status.md"), document("log.md"), document("charter.md")]);
  const snapshot = { status: digest(status.trim()), logLength: log.length, logHash: digest(log) };
  if (previous) {
    if (previous.status === snapshot.status) throw new Error("Update status.md before ending the leg.");
    if (digest(log.slice(0, previous.logLength)) !== previous.logHash || !log.slice(previous.logLength).trim()) {
      throw new Error("Preserve log.md and append a new leg entry.");
    }
  }
  return snapshot;
}

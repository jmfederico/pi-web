import { constants } from "node:buffer";
import { open, writeFile } from "node:fs/promises";

/** Byte length of each entry line in an oversized session file, newline included. */
export const OVERSIZED_LINE_BYTES = 1024 * 1024;

/**
 * Write a session file longer than the longest string V8 can build: `header`,
 * then the entries of appendOversizedEntries. Returns the entry ids in file order.
 */
export async function writeOversizedSessionFile(path: string, header: Record<string, unknown>): Promise<string[]> {
  await writeFile(path, `${JSON.stringify(header)}\n`);
  return appendOversizedEntries(path);
}

/**
 * Append more bytes than the longest string V8 can build to `path`: a
 * parent-linked chain of message entries, each padded with JSON whitespace to
 * one line of OVERSIZED_LINE_BYTES. Returns the entry ids in file order.
 */
export async function appendOversizedEntries(path: string): Promise<string[]> {
  const count = Math.floor(constants.MAX_STRING_LENGTH / OVERSIZED_LINE_BYTES) + 1;
  const ids: string[] = [];
  const handle = await open(path, "a");
  try {
    for (let index = 0; index < count; index += 1) {
      const id = `m${String(index)}`;
      const entry = { type: "message", id, parentId: ids.at(-1) ?? null, message: { role: "user", content: id } };
      const line = Buffer.alloc(OVERSIZED_LINE_BYTES, " ");
      line.write(JSON.stringify(entry));
      line[OVERSIZED_LINE_BYTES - 1] = 0x0a;
      await handle.write(line);
      ids.push(id);
    }
  } finally {
    await handle.close();
  }
  return ids;
}

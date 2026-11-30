import { lstat, readdir } from "node:fs/promises";
import { isAbsolute, join, win32 } from "node:path";
import type { FileTreeEntry, FileTreeResponse, PiWebPathAccessConfig } from "../../shared/apiTypes.js";
import { resolveWorkspacePathAccessTarget } from "./pathAccessPolicy.js";

const MAX_ENTRIES = 1000;

export interface WorkspaceTreeOptions {
  /**
   * Include per-entry size and modification time. Filling them costs one
   * `lstat` per entry, so explorers that render names and types only can opt
   * out and pay a single `readdir` per directory instead.
   */
  readonly metadata?: boolean;
}

export async function listWorkspaceTree(rootPath: string, path: string | undefined, pathAccess?: PiWebPathAccessConfig, options: WorkspaceTreeOptions = {}): Promise<FileTreeResponse> {
  const { target, displayPath } = await resolveWorkspacePathAccessTarget(rootPath, path, pathAccess);
  const stat = await lstat(target);
  if (!stat.isDirectory()) throw new Error("Path is not a directory");

  const dirents = await readdir(target, { withFileTypes: true });
  const sorted = dirents.sort((a, b) => {
    if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
  const selected = sorted.slice(0, MAX_ENTRIES);
  const withMetadata = options.metadata !== false;
  const entries = await Promise.all(selected.map(async (entry): Promise<FileTreeEntry> => {
    const childPath = appendRequestPath(displayPath, entry.name);
    const type: FileTreeEntry["type"] = entry.isDirectory() ? "directory" : entry.isSymbolicLink() ? "symlink" : "file";
    if (!withMetadata) return { name: entry.name, path: childPath, type };
    const childStat = await lstat(join(target, entry.name));
    return { name: entry.name, path: childPath, type, size: childStat.size, modifiedAt: childStat.mtime.toISOString() };
  }));

  return { path: displayPath, entries, scannedAt: new Date().toISOString(), truncated: sorted.length > selected.length };
}

function appendRequestPath(base: string, name: string): string {
  if (base === "") return name;
  if (isAbsolute(base) || win32.isAbsolute(base)) return join(base, name);
  if (base.endsWith("/") || base.endsWith("\\")) return `${base}${name}`;
  return `${base}/${name}`;
}

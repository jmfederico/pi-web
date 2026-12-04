import { lstat, mkdir, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";

/** Resolve the parent directories of a workspace entry, leaving the entry itself unresolved.
 *  Operations on the returned path act on a symlink rather than its target. */
export async function resolveWorkspaceEntry(rootPath: string, relativePath: string, options: { createParents?: boolean } = {}): Promise<{ root: string; entry: string; relativePath: string }> {
  const requested = normalizeRelativePath(relativePath);
  if (requested === "") throw new Error("Path must name an entry inside the workspace");
  const root = await realpath(rootPath);
  const target = join(root, requested);
  const parent = dirname(target);
  if (options.createParents === true) {
    // Check the deepest existing folder before creating anything below it.
    ensureInside(root, await realpath(await nearestExistingPath(parent)));
    await mkdir(parent, { recursive: true });
  }
  const entry = join(await realpath(parent), basename(target));
  ensureInside(root, entry);
  return { root, entry, relativePath: requested };
}

async function nearestExistingPath(path: string): Promise<string> {
  for (let current = path; ; current = dirname(current)) {
    try {
      await lstat(current);
      return current;
    } catch (error: unknown) {
      if (!isNodeErrorWithCode(error, "ENOENT") || dirname(current) === current) throw error;
    }
  }
}

export async function resolveParentInsideWorkspace(rootPath: string, relativePath: string): Promise<{ root: string; target: string; relativePath: string }> {
  const requested = normalizeRelativePath(relativePath);
  const root = await realpath(rootPath);
  const target = join(root, requested);
  ensureInside(root, target);
  return { root, target, relativePath: requested };
}

export function normalizeRelativePath(input: string | undefined): string {
  const value = input ?? "";
  if (value === "" || value === ".") return "";
  if (isAbsolute(value)) throw new Error("Absolute paths are not allowed");
  const parts = value.split(/[\\/]+/).filter((part) => part !== "" && part !== ".");
  if (parts.some((part) => part === "..")) throw new Error("Path traversal is not allowed");
  return parts.join("/");
}

export function isNodeErrorWithCode(error: unknown, code: string): error is NodeJS.ErrnoException {
  return typeof error === "object" && error !== null && "code" in error && error.code === code;
}

export function ensureInside(root: string, target: string): void {
  const rel = relative(root, target);
  if (rel === "") return;
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) throw new Error("Path escapes workspace");
  if (sep !== "/" && rel.split(sep).includes("..")) throw new Error("Path escapes workspace");
}

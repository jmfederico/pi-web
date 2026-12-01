import { lstat, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import type { MoveWorkspaceDirectoryResponse } from "../../shared/apiTypes.js";
import { ensureInside, isNodeErrorWithCode, normalizeRelativePath } from "./pathSafety.js";
import { renameEntryNoReplace } from "./renameEntryNoReplace.js";

export async function moveWorkspaceDirectory(rootPath: string, fromPath: string | undefined, toPath: string | undefined): Promise<MoveWorkspaceDirectoryResponse> {
  const from = movePath(fromPath, "fromPath");
  const to = movePath(toPath, "toPath");
  const root = await realpath(rootPath);
  const source = await resolveEntry(root, from);
  const entry = await lstat(source.path);
  if (!entry.isDirectory() && !entry.isSymbolicLink()) throw new Error("Source path is not a directory or symlink");

  const destination = await resolveEntry(root, to);
  if (relative(source.path, destination.path) === "") throw new Error(`Destination already exists: ${to}`);
  if (entry.isDirectory()) {
    const sourceDirectory = await realpath(source.path);
    ensureInside(root, sourceDirectory);
    if (relative(root, sourceDirectory) === "") throw new Error("Cannot move the workspace root");
    const parentFromSource = relative(sourceDirectory, destination.parent);
    if (!isAbsolute(parentFromSource) && parentFromSource !== ".." && !parentFromSource.startsWith(`..${sep}`)) {
      throw new Error("Cannot move a directory into itself");
    }
  }

  try {
    await renameEntryNoReplace({
      root,
      source: { parent: parentComponents(root, source.parent), name: basename(source.path) },
      destination: { parent: parentComponents(root, destination.parent), name: basename(destination.path) },
    });
  } catch (error: unknown) {
    if (isNodeErrorWithCode(error, "EEXIST")) throw new Error(`Destination already exists: ${to}`, { cause: error });
    if (isNodeErrorWithCode(error, "EXDEV")) throw new Error("Cannot move a directory across filesystems", { cause: error });
    throw error;
  }
  return { fromPath: from, toPath: to };
}

function parentComponents(root: string, parent: string): string[] {
  const path = relative(root, parent);
  return path === "" ? [] : path.split(sep);
}

function movePath(path: string | undefined, parameter: string): string {
  if (typeof path !== "string" || path === "") throw new Error(`${parameter} query parameter is required and must be a single path`);
  // Native bindings take NUL-terminated paths. Win32 also reserves ':' for
  // drive prefixes and streams, neither of which denotes a directory entry.
  if (path.includes("\0") || (process.platform === "win32" && path.includes(":"))) throw new Error(`Invalid ${parameter}`);
  const normalized = normalizeRelativePath(path);
  if (normalized === "") throw new Error("Cannot move or replace the workspace root");
  return normalized;
}

async function resolveEntry(root: string, path: string): Promise<{ parent: string; path: string }> {
  const target = join(root, path);
  const parent = await realpath(dirname(target));
  ensureInside(root, parent);
  // Keep the final component unresolved so a symlink is moved as an entry.
  const entry = join(parent, basename(target));
  ensureInside(root, entry);
  return { parent, path: entry };
}

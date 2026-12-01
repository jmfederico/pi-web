import { lstat, realpath, rename } from "node:fs/promises";
import { basename, dirname, join, relative } from "node:path";
import type { MoveWorkspaceDirectoryResponse } from "../../shared/apiTypes.js";
import { ensureInside, normalizeRelativePath } from "./pathSafety.js";

export async function moveWorkspaceDirectory(rootPath: string, fromPath: string | undefined, toPath: string | undefined): Promise<MoveWorkspaceDirectoryResponse> {
  const from = movePath(fromPath, "fromPath");
  const to = movePath(toPath, "toPath");
  const root = await realpath(rootPath);
  const source = await resolveEntry(root, from);
  if (!(await lstat(source)).isDirectory()) throw new Error("Source path is not a directory");
  const canonicalSource = await realpath(source);
  ensureInside(root, canonicalSource);
  if (relative(root, canonicalSource) === "") throw new Error("Cannot move the workspace root");

  const destination = await resolveEntry(root, to);
  // Use the entry paths, not their resolved targets. The filesystem decides
  // whether the rename works, including whether it can replace an empty directory.
  await rename(source, destination);
  return { fromPath: from, toPath: to };
}

function movePath(path: string | undefined, parameter: string): string {
  if (typeof path !== "string" || path === "") throw new Error(`${parameter} query parameter is required and must be a single path`);
  // On Windows, drive prefixes and alternate data streams are not workspace entries.
  if (path.includes("\0") || (process.platform === "win32" && path.includes(":"))) throw new Error(`Invalid ${parameter}`);
  const normalized = normalizeRelativePath(path);
  if (normalized === "") throw new Error("Cannot move or replace the workspace root");
  return normalized;
}

async function resolveEntry(root: string, path: string): Promise<string> {
  const target = join(root, path);
  const parent = await realpath(dirname(target));
  const entry = join(parent, basename(target));
  ensureInside(root, entry);
  return entry;
}

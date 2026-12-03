import { lstat, open, realpath, rename, rm, rmdir, stat, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, join, relative } from "node:path";
import type { DeleteWorkspaceDirectoryOptions, DeleteWorkspaceFileResponse, FileContentMediaType, FileContentResponse, MoveWorkspaceFileOptions, MoveWorkspaceFileResponse, PiWebPathAccessConfig, WriteWorkspaceFileOptions, WriteWorkspaceFileResponse } from "../../shared/apiTypes.js";
import { classifyWorkspaceFile, MAX_WORKSPACE_FILE_CONTENT_BYTES, type WorkspaceFileClassification } from "../../shared/workspaceFiles.js";
import { resolveWorkspacePathAccessTarget } from "./pathAccessPolicy.js";
import { ensureInside, isNodeErrorWithCode, resolveParentInsideWorkspace, resolveWorkspaceEntry } from "./pathSafety.js";

export async function readWorkspaceFile(rootPath: string, path: string | undefined, pathAccess?: PiWebPathAccessConfig): Promise<FileContentResponse> {
  if (path === undefined || path === "") throw new Error("path query parameter is required");
  const { target, displayPath } = await resolveWorkspacePathAccessTarget(rootPath, path, pathAccess);
  const s = await stat(target);
  if (!s.isFile()) throw new Error("Path is not a file");
  const bytesToRead = Math.min(s.size, MAX_WORKSPACE_FILE_CONTENT_BYTES);
  const buffer = await readFilePrefix(target, bytesToRead);
  const classification = classifyWorkspaceFile(displayPath);
  const media = mediaForClassification(classification);
  // Text-source formats (HTML, Markdown, SVG) retain capped literal UTF-8
  // source for Raw mode. Raster image and PDF bytes stay out of JSON and are
  // served only by the preview response.
  const binary = classification?.source === "stream" || (classification === undefined && isProbablyBinary(buffer));
  return {
    path: displayPath,
    ...languageForPath(displayPath),
    ...media,
    encoding: "utf8",
    size: s.size,
    modifiedAt: s.mtime.toISOString(),
    content: binary ? "" : buffer.toString("utf8"),
    truncated: s.size > MAX_WORKSPACE_FILE_CONTENT_BYTES,
    binary,
  };
}

async function readFilePrefix(target: string, bytesToRead: number): Promise<Buffer> {
  if (bytesToRead === 0) return Buffer.alloc(0);
  const buffer = Buffer.alloc(bytesToRead);
  const handle = await open(target, "r");
  try {
    const result = await handle.read(buffer, 0, bytesToRead, 0);
    return buffer.subarray(0, result.bytesRead);
  } finally {
    await handle.close();
  }
}

export async function writeWorkspaceFile(rootPath: string, path: string | undefined, content: Buffer, options: WriteWorkspaceFileOptions = {}): Promise<WriteWorkspaceFileResponse> {
  if (path === undefined || path === "") throw new Error("path query parameter is required");

  const createDirs = options.createDirs ?? true;
  const overwrite = options.overwrite ?? true;
  const { root, entry, relativePath } = await resolveWorkspaceEntry(rootPath, path, { createParents: createDirs });
  const existing = await lstatIfExists(entry);
  if (existing !== undefined && !existing.isFile() && !existing.isSymbolicLink()) throw new Error("Path is not a file");
  if (existing !== undefined && !overwrite) throw new Error(`File already exists: ${relativePath}`);
  // Saving content through a link updates the file it points to, as an editor does.
  const target = existing?.isSymbolicLink() === true ? await linkedWorkspaceFile(root, entry) : entry;
  try {
    // With overwrite disabled, the exclusive flag makes the filesystem refuse an existing entry.
    await writeFile(target, content, { flag: overwrite ? "w" : "wx" });
  } catch (error: unknown) {
    if (isNodeErrorWithCode(error, "EEXIST")) throw new Error(`File already exists: ${relativePath}`, { cause: error });
    throw error;
  }

  const s = await stat(target);
  return {
    path: relativePath,
    size: s.size,
    modifiedAt: s.mtime.toISOString(),
    created: existing === undefined,
  };
}

async function linkedWorkspaceFile(root: string, link: string): Promise<string> {
  const target = await realpath(link).catch((error: unknown) => {
    if (isNodeErrorWithCode(error, "ENOENT")) throw new Error("Symlink target does not exist", { cause: error });
    throw error;
  });
  ensureInside(root, target);
  if (!(await stat(target)).isFile()) throw new Error("Path is not a file");
  return target;
}

async function lstatIfExists(path: string): Promise<Awaited<ReturnType<typeof lstat>> | undefined> {
  try {
    return await lstat(path);
  } catch (error: unknown) {
    if (isNodeErrorWithCode(error, "ENOENT")) return undefined;
    throw error;
  }
}

export async function deleteWorkspaceFile(rootPath: string, path: string | undefined): Promise<DeleteWorkspaceFileResponse> {
  if (path === undefined || path === "") throw new Error("path query parameter is required");
  // Use resolveParentInsideWorkspace + lstat so that deleting a symlink
  // deletes the symlink itself, not the target it points to.
  // resolveInsideWorkspace would call realpath on the target, following
  // symlinks and resolving the symlink's destination instead.
  const { root, target, relativePath } = await resolveParentInsideWorkspace(rootPath, path);
  try {
    // Resolve symlinks in the parent path to prevent escape via a symlinked
    // parent directory. The final path component is intentionally NOT resolved
    // so that lstat/unlink act on the entry itself (deleting a symlink rather
    // than the file it points to).
    const realParent = await realpath(dirname(target));
    const realTarget = join(realParent, basename(target));
    ensureInside(root, realTarget);
    const s = await lstat(realTarget);
    // Allow deleting regular files and symlinks, but not directories
    if (s.isDirectory()) throw new Error("Path is a directory, use directory deletion instead");
    await unlink(realTarget);
    return { path: relativePath, existed: true };
  } catch (error: unknown) {
    if (isNodeErrorWithCode(error, "ENOENT")) return { path: relativePath, existed: false };
    throw error;
  }
}

export async function deleteWorkspaceDirectory(rootPath: string, path: string | undefined, options: DeleteWorkspaceDirectoryOptions = {}): Promise<DeleteWorkspaceFileResponse> {
  if (path === undefined || path === "") throw new Error("path query parameter is required");
  const { root, target, relativePath } = await resolveParentInsideWorkspace(rootPath, path);
  if (relativePath === "") throw new Error("Cannot delete the workspace root");

  let realTarget: string;
  let entry: Awaited<ReturnType<typeof lstat>>;
  try {
    const realParent = await realpath(dirname(target));
    ensureInside(root, realParent);
    realTarget = join(realParent, basename(target));
    entry = await lstat(realTarget);
  } catch (error: unknown) {
    if (isNodeErrorWithCode(error, "ENOENT")) return { path: relativePath, existed: false };
    throw error;
  }

  if (entry.isSymbolicLink()) {
    await unlink(realTarget);
  } else {
    if (!entry.isDirectory()) throw new Error("Path is not a directory");
    // Check filesystem aliases as well as normalized input before removing a real directory.
    const canonicalTarget = await realpath(realTarget);
    ensureInside(root, canonicalTarget);
    if (relative(root, canonicalTarget) === "") throw new Error("Cannot delete the workspace root");
    // Do not pass the resolved path to deletion; the operation must target the entry itself.
    if (options.recursive === true) await rm(realTarget, { recursive: true });
    else await rmdir(realTarget);
  }
  return { path: relativePath, existed: true };
}

export async function moveWorkspaceFile(rootPath: string, fromPath: string | undefined, toPath: string | undefined, options: MoveWorkspaceFileOptions = {}): Promise<MoveWorkspaceFileResponse> {
  if (fromPath === undefined || fromPath === "") throw new Error("fromPath query parameter is required");
  if (toPath === undefined || toPath === "") throw new Error("toPath query parameter is required");

  const createDirs = options.createDirs ?? true;
  const overwrite = options.overwrite ?? false;

  // Move the selected entry: a symlink is renamed, not its target.
  const { entry: source, relativePath: fromRelative } = await resolveWorkspaceEntry(rootPath, fromPath);
  const sourceEntry = await lstatIfExists(source);
  if (sourceEntry === undefined) throw new Error("Path does not exist");
  if (!sourceEntry.isFile() && !sourceEntry.isSymbolicLink()) throw new Error("Source path is not a file or symlink");

  const { entry: destination, relativePath: destRelative } = await resolveWorkspaceEntry(rootPath, toPath, { createParents: createDirs });
  // Node's rename has no portable no-replace option. This check refuses an
  // existing destination but cannot reserve it until the rename.
  if (!overwrite && await lstatIfExists(destination) !== undefined) throw new Error(`File already exists: ${destRelative}`);

  await rename(source, destination);
  const moved = await lstat(destination);
  return { fromPath: fromRelative, toPath: destRelative, size: moved.size, modifiedAt: moved.mtime.toISOString() };
}

function isProbablyBinary(buffer: Buffer): boolean {
  const sample = buffer.subarray(0, Math.min(buffer.length, 8192));
  return sample.includes(0);
}

function languageForPath(path: string): { language?: string } {
  const ext = path.split(".").pop()?.toLowerCase();
  const languages: Record<string, string | undefined> = {
    ts: "typescript",
    tsx: "typescript",
    js: "javascript",
    jsx: "javascript",
    json: "json",
    md: "markdown",
    markdown: "markdown",
    css: "css",
    htm: "html",
    html: "html",
    py: "python",
    rs: "rust",
    go: "go",
    sh: "shell",
    yml: "yaml",
    yaml: "yaml",
  };
  const language = ext === undefined ? undefined : languages[ext];
  return language === undefined ? {} : { language };
}

function mediaForClassification(classification: WorkspaceFileClassification | undefined): { mediaType?: FileContentMediaType; mimeType?: string } {
  if (classification === undefined) return {};
  return {
    mediaType: classification.mediaType,
    ...("previewMimeType" in classification ? { mimeType: classification.previewMimeType } : {}),
  };
}

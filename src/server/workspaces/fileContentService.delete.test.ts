import { lstat, mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { deleteWorkspaceDirectory, deleteWorkspaceFile, readWorkspaceFile } from "./fileContentService.js";
import { cleanupTempWorkspaces, createTempWorkspace } from "./fileContentService.testSupport.js";

afterEach(async () => {
  await cleanupTempWorkspaces();
});

describe("deleteWorkspaceFile", () => {
  it("deletes an existing file and returns existed: true", async () => {
    const root = await createTempWorkspace();
    await writeFile(join(root, "notes.txt"), "hello");

    const result = await deleteWorkspaceFile(root, "notes.txt");

    expect(result).toMatchObject({ path: "notes.txt", existed: true });
    await expect(readWorkspaceFile(root, "notes.txt")).rejects.toThrow("Path does not exist");
  });

  it("returns existed: false when deleting a non-existent file", async () => {
    const root = await createTempWorkspace();

    const result = await deleteWorkspaceFile(root, "missing.txt");

    expect(result).toMatchObject({ path: "missing.txt", existed: false });
  });

  it("rejects deleting a directory", async () => {
    const root = await createTempWorkspace();
    await mkdir(join(root, "mydir"), { recursive: true });

    await expect(deleteWorkspaceFile(root, "mydir")).rejects.toThrow("Path is a directory");
  });

  it("rejects traversal and absolute paths", async () => {
    const root = await createTempWorkspace();

    await expect(deleteWorkspaceFile(root, "../secret.txt")).rejects.toThrow("Path traversal is not allowed");
    await expect(deleteWorkspaceFile(root, "/etc/passwd")).rejects.toThrow("Absolute paths are not allowed");
  });

  it("rejects missing path", async () => {
    const root = await createTempWorkspace();

    await expect(deleteWorkspaceFile(root, undefined)).rejects.toThrow("path query parameter is required");
    await expect(deleteWorkspaceFile(root, "")).rejects.toThrow("path query parameter is required");
  });

  it("deletes a symlink itself, not its target", async () => {
    const root = await createTempWorkspace();
    const outsideDir = await createTempWorkspace("pi-web-outside-delete-");
    await writeFile(join(outsideDir, "real.txt"), "real content");
    // Create a symlink inside the workspace pointing outside
    await symlink(join(outsideDir, "real.txt"), join(root, "link.txt"));

    const result = await deleteWorkspaceFile(root, "link.txt");

    expect(result).toMatchObject({ path: "link.txt", existed: true });
    // The symlink should be gone, but the target file should still exist
    await expect(readWorkspaceFile(root, "link.txt")).rejects.toThrow("Path does not exist");
    const realContent = await readFile(join(outsideDir, "real.txt"), "utf8");
    expect(realContent).toBe("real content");
  });

  it("prevents deleting through a symlinked parent directory that escapes the workspace", async () => {
    const root = await createTempWorkspace();
    await mkdir(join(root, "subdir"), { recursive: true });
    // A real file living outside the workspace that must not be deletable.
    const outsideDir = await createTempWorkspace("pi-web-outside-delete-parent-");
    await writeFile(join(outsideDir, "victim.txt"), "important");
    // A symlinked parent directory inside the workspace pointing outside.
    await symlink(outsideDir, join(root, "subdir", "escape"), "junction");

    await expect(deleteWorkspaceFile(root, "subdir/escape/victim.txt")).rejects.toThrow("Path escapes workspace");
    // The outside file must survive.
    const realContent = await readFile(join(outsideDir, "victim.txt"), "utf8");
    expect(realContent).toBe("important");
  });
});

describe("deleteWorkspaceDirectory", () => {
  it("removes an empty directory without recursion and reports subsequent absence", async () => {
    const root = await createTempWorkspace();
    await mkdir(join(root, "empty"));

    await expect(deleteWorkspaceDirectory(root, "./empty/")).resolves.toEqual({ path: "empty", existed: true });
    await expect(deleteWorkspaceDirectory(root, "empty")).resolves.toEqual({ path: "empty", existed: false });
  });

  it("requires opt-in for non-empty directories and never follows links in the tree", async () => {
    const root = await createTempWorkspace();
    const outside = await createTempWorkspace();
    const nested = join(root, "tree", "nested");
    await mkdir(nested, { recursive: true });
    await writeFile(join(nested, "inside.txt"), "delete");
    await writeFile(join(outside, "outside.txt"), "keep");
    await symlink(outside, join(nested, "link"), "junction");

    await expect(deleteWorkspaceDirectory(root, "tree")).rejects.toThrow();
    await expect(readFile(join(nested, "inside.txt"), "utf8")).resolves.toBe("delete");
    await expect(deleteWorkspaceDirectory(root, "tree", { recursive: true })).resolves.toEqual({ path: "tree", existed: true });
    await expect(lstat(join(root, "tree"))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(readFile(join(outside, "outside.txt"), "utf8")).resolves.toBe("keep");
  });

  it("unlinks a final directory symlink but refuses deletion through it", async () => {
    const root = await createTempWorkspace();
    const outside = await createTempWorkspace();
    await mkdir(join(outside, "subdir"));
    await symlink(outside, join(root, "link"), "junction");

    await expect(deleteWorkspaceDirectory(root, "link/subdir", { recursive: true })).rejects.toThrow("Path escapes workspace");
    await expect(deleteWorkspaceDirectory(root, "link/")).resolves.toEqual({ path: "link", existed: true });
    await expect(lstat(join(root, "link"))).rejects.toMatchObject({ code: "ENOENT" });
    expect((await lstat(join(outside, "subdir"))).isDirectory()).toBe(true);
  });

  it("refuses the root, traversal, absolute paths, and regular files", async () => {
    const root = await createTempWorkspace();
    await writeFile(join(root, "keep.txt"), "keep");
    const recursive = { recursive: true };

    await expect(deleteWorkspaceDirectory(root, "././", recursive)).rejects.toThrow("Cannot delete the workspace root");
    await expect(deleteWorkspaceDirectory(root, "../outside", recursive)).rejects.toThrow("Path traversal is not allowed");
    await expect(deleteWorkspaceDirectory(root, root, recursive)).rejects.toThrow("Absolute paths are not allowed");
    await expect(deleteWorkspaceDirectory(root, "keep.txt", recursive)).rejects.toThrow("Path is not a directory");
    await expect(readFile(join(root, "keep.txt"), "utf8")).resolves.toBe("keep");
  });
});

import { lstat, mkdir, readFile, readlink, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { moveWorkspaceDirectory } from "./directoryMoveService.js";
import { cleanupTempWorkspaces, createTempWorkspace } from "./fileContentService.testSupport.js";
import { renameEntryNoReplace } from "./renameEntryNoReplace.js";

afterEach(cleanupTempWorkspaces);

describe("moveWorkspaceDirectory", () => {
  it("renames and reparents a tree with its contents, empty directories, and links intact", async () => {
    const root = await createTempWorkspace();
    const outside = await createTempWorkspace();
    await mkdir(join(root, "tree", "nested", "empty"), { recursive: true });
    await mkdir(join(root, "destination"));
    await writeFile(join(root, "tree", "nested", "file.txt"), "contents");
    const link = join(root, "tree", "nested", "link");
    await symlink(outside, link, "junction");
    const linkTarget = await readlink(link);
    const before = await lstat(join(root, "tree"));

    await expect(moveWorkspaceDirectory(root, "./tree/", "renamed folder")).resolves.toEqual({
      fromPath: "tree", toPath: "renamed folder",
    });
    await expect(moveWorkspaceDirectory(root, "renamed folder", "destination\\new tree/")).resolves.toEqual({
      fromPath: "renamed folder", toPath: "destination/new tree",
    });
    const moved = join(root, "destination", "new tree");
    await expect(lstat(join(root, "tree"))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(lstat(join(root, "renamed folder"))).rejects.toMatchObject({ code: "ENOENT" });
    expect((await lstat(moved)).ino).toBe(before.ino);
    expect((await lstat(join(moved, "nested", "empty"))).isDirectory()).toBe(true);
    await expect(readFile(join(moved, "nested", "file.txt"), "utf8")).resolves.toBe("contents");
    await expect(readlink(join(moved, "nested", "link"))).resolves.toBe(linkTarget);
  });

  it("moves a final symlink entry without resolving its target", async () => {
    const root = await createTempWorkspace();
    const outside = await createTempWorkspace();
    await writeFile(join(outside, "keep.txt"), "keep");
    await symlink(outside, join(root, "link"), "junction");
    const linkTarget = await readlink(join(root, "link"));

    await moveWorkspaceDirectory(root, "link/", "moved");

    await expect(lstat(join(root, "link"))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(readlink(join(root, "moved"))).resolves.toBe(linkTarget);
    await expect(readFile(join(outside, "keep.txt"), "utf8")).resolves.toBe("keep");
  });

  it("does not replace an empty directory or a dangling symlink", async () => {
    const root = await createTempWorkspace();
    await mkdir(join(root, "source"));
    await mkdir(join(root, "empty"));
    await symlink(join(root, "missing"), join(root, "dangling"), "junction");
    await writeFile(join(root, "source", "keep.txt"), "keep");
    const before = await lstat(join(root, "empty"));
    const linkTarget = await readlink(join(root, "dangling"));

    await expect(moveWorkspaceDirectory(root, "source", "empty")).rejects.toThrow();
    await expect(moveWorkspaceDirectory(root, "source", "dangling")).rejects.toThrow();
    expect((await lstat(join(root, "empty"))).ino).toBe(before.ino);
    await expect(readlink(join(root, "dangling"))).resolves.toBe(linkTarget);
    await expect(readFile(join(root, "source", "keep.txt"), "utf8")).resolves.toBe("keep");
  });

  it("permits an in-workspace parent alias but rejects nesting a directory inside itself through an alias", async () => {
    const root = await createTempWorkspace();
    await mkdir(join(root, "child", "nested"), { recursive: true });
    await symlink(join(root, "child", "nested"), join(root, "alias"), "junction");
    await mkdir(join(root, "other"));

    await expect(moveWorkspaceDirectory(root, "child", "alias/invalid")).rejects.toThrow("Cannot move a directory into itself");
    await expect(moveWorkspaceDirectory(root, "other", "alias/valid")).resolves.toEqual({ fromPath: "other", toPath: "alias/valid" });
    expect((await lstat(join(root, "child", "nested", "valid"))).isDirectory()).toBe(true);
  });

  it("rejects source and destination parent symlinks that escape the workspace", async () => {
    const root = await createTempWorkspace();
    const outside = await createTempWorkspace();
    await mkdir(join(root, "folder"));
    await mkdir(join(outside, "folder"));
    await symlink(outside, join(root, "escape"), "junction");

    await expect(moveWorkspaceDirectory(root, "escape/folder", "inside")).rejects.toThrow("Path escapes workspace");
    await expect(moveWorkspaceDirectory(root, "folder", "escape/outside")).rejects.toThrow("Path escapes workspace");
    expect((await lstat(join(outside, "folder"))).isDirectory()).toBe(true);
    await expect(lstat(join(outside, "outside"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it.each(["source", "destination"] as const)("refuses a link inserted into the canonical %s parent path before the native move", async (side) => {
    const root = await createTempWorkspace();
    const outside = await createTempWorkspace();
    await mkdir(join(outside, "parent", "from"), { recursive: true });
    await mkdir(join(root, "from"));
    await symlink(outside, join(root, "replaced"), "junction");
    const substitutedParent = ["replaced", "parent"];

    await expect(renameEntryNoReplace({
      root,
      source: { parent: side === "source" ? substitutedParent : [], name: "from" },
      destination: { parent: side === "destination" ? substitutedParent : [], name: "to" },
    })).rejects.toThrow();
    expect((await lstat(join(root, "from"))).isDirectory()).toBe(true);
    expect((await lstat(join(outside, "parent", "from"))).isDirectory()).toBe(true);
    await expect(lstat(join(root, "to"))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(lstat(join(outside, "parent", "to"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("rejects root paths, invalid paths, files, and missing destination parents", async () => {
    const root = await createTempWorkspace();
    await mkdir(join(root, "folder"));
    await writeFile(join(root, "file.txt"), "keep");

    await expect(moveWorkspaceDirectory(root, "././", "folder")).rejects.toThrow("workspace root");
    await expect(moveWorkspaceDirectory(root, "folder", ".")).rejects.toThrow("workspace root");
    await expect(moveWorkspaceDirectory(root, root, "new")).rejects.toThrow();
    await expect(moveWorkspaceDirectory(root, "folder", "../new")).rejects.toThrow("Path traversal is not allowed");
    await expect(moveWorkspaceDirectory(root, "folder", "new\0suffix")).rejects.toThrow("Invalid toPath");
    await expect(moveWorkspaceDirectory(root, "file.txt", "new")).rejects.toThrow("Source path is not a directory");
    await expect(moveWorkspaceDirectory(root, "folder", "missing/new")).rejects.toMatchObject({ code: "ENOENT" });
    expect((await lstat(join(root, "folder"))).isDirectory()).toBe(true);
  });
});

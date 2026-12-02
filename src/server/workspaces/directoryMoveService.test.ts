import { lstat, mkdir, readFile, readlink, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { moveWorkspaceDirectory } from "./directoryMoveService.js";
import { cleanupTempWorkspaces, createTempWorkspace } from "./fileContentService.testSupport.js";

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

    await expect(moveWorkspaceDirectory(root, "./tree/", "..renamed café")).resolves.toEqual({
      fromPath: "tree", toPath: "..renamed café",
    });
    await expect(moveWorkspaceDirectory(root, "..renamed café", "destination\\new tree 𐐷/")).resolves.toEqual({
      fromPath: "..renamed café", toPath: "destination/new tree 𐐷",
    });
    const moved = join(root, "destination", "new tree 𐐷");
    await expect(lstat(join(root, "tree"))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(lstat(join(root, "..renamed café"))).rejects.toMatchObject({ code: "ENOENT" });
    expect((await lstat(moved)).ino).toBe(before.ino);
    expect((await lstat(join(moved, "nested", "empty"))).isDirectory()).toBe(true);
    await expect(readFile(join(moved, "nested", "file.txt"), "utf8")).resolves.toBe("contents");
    await expect(readlink(join(moved, "nested", "link"))).resolves.toBe(linkTarget);
  });

  it("rejects a source symlink instead of moving it or its target", async () => {
    const root = await createTempWorkspace();
    await mkdir(join(root, "target"));
    await writeFile(join(root, "target", "keep.txt"), "keep");
    await symlink(join(root, "target"), join(root, "link"), "junction");
    const linkTarget = await readlink(join(root, "link"));

    await expect(moveWorkspaceDirectory(root, "link/", "moved")).rejects.toThrow("Source path is not a directory");
    await expect(lstat(join(root, "moved"))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(readlink(join(root, "link"))).resolves.toBe(linkTarget);
    await expect(readFile(join(root, "target", "keep.txt"), "utf8")).resolves.toBe("keep");
  });

  // Windows can reject an existing directory even when it is empty.
  it.skipIf(process.platform === "win32")("allows replacing an empty destination directory where supported", async () => {
    const root = await createTempWorkspace();
    await mkdir(join(root, "source"));
    await mkdir(join(root, "empty"));
    await writeFile(join(root, "source", "moved.txt"), "contents");

    await moveWorkspaceDirectory(root, "source", "empty");

    await expect(lstat(join(root, "source"))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(readFile(join(root, "empty", "moved.txt"), "utf8")).resolves.toBe("contents");
  });

  it("leaves a populated destination directory, file, and symlink unchanged", async () => {
    const root = await createTempWorkspace();
    await mkdir(join(root, "source"));
    await mkdir(join(root, "destination"));
    await writeFile(join(root, "source", "keep.txt"), "source");
    await writeFile(join(root, "destination", "keep.txt"), "destination");
    await writeFile(join(root, "file.txt"), "file");
    await symlink(join(root, "missing"), join(root, "link"), "junction");
    const linkTarget = await readlink(join(root, "link"));

    await expect(moveWorkspaceDirectory(root, "source", "destination")).rejects.toThrow();
    await expect(moveWorkspaceDirectory(root, "source", "file.txt")).rejects.toThrow("Destination path is not a directory");
    await expect(moveWorkspaceDirectory(root, "source", "link")).rejects.toThrow("Destination path is not a directory");
    await expect(readFile(join(root, "source", "keep.txt"), "utf8")).resolves.toBe("source");
    await expect(readFile(join(root, "destination", "keep.txt"), "utf8")).resolves.toBe("destination");
    await expect(readFile(join(root, "file.txt"), "utf8")).resolves.toBe("file");
    await expect(readlink(join(root, "link"))).resolves.toBe(linkTarget);
  });

  it("permits an in-workspace parent alias but rejects nesting a directory inside itself through an alias", async () => {
    const root = await createTempWorkspace();
    await mkdir(join(root, "child", "nested"), { recursive: true });
    await symlink(join(root, "child", "nested"), join(root, "alias"), "junction");
    await mkdir(join(root, "other"));

    await expect(moveWorkspaceDirectory(root, "child", "alias/invalid")).rejects.toThrow();
    expect((await lstat(join(root, "child", "nested"))).isDirectory()).toBe(true);
    await expect(lstat(join(root, "child", "nested", "invalid"))).rejects.toMatchObject({ code: "ENOENT" });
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

import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { ensureInside, normalizeRelativePath } from "./pathSafety.js";

describe("normalizeRelativePath", () => {
  it("normalizes separators and dot segments", () => {
    expect(normalizeRelativePath("./src//client\\main.ts")).toBe("src/client/main.ts");
  });

  it("rejects absolute paths", () => {
    expect(() => normalizeRelativePath("/etc/passwd")).toThrow("Absolute paths are not allowed");
  });

  it("rejects traversal", () => {
    expect(() => normalizeRelativePath("src/../secret")).toThrow("Path traversal is not allowed");
  });
});

describe("ensureInside", () => {
  const root = resolve("workspace");

  it("allows an entry name beginning with two dots", () => {
    expect(() => { ensureInside(root, join(root, "..cache", "entry")); }).not.toThrow();
  });

  it("rejects the parent and sibling paths", () => {
    expect(() => { ensureInside(root, dirname(root)); }).toThrow("Path escapes workspace");
    expect(() => { ensureInside(root, join(dirname(root), "sibling")); }).toThrow("Path escapes workspace");
  });
});

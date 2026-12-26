// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";
import { defineProjectTree } from "./ProjectTree.js";

it("focuses a tree element that another copy of the plugin defined", async () => {
  defineProjectTree();
  vi.resetModules();
  const second = await import("./ProjectTree.js");
  second.defineProjectTree();
  const body = document.createElement("div");
  const tree = document.createElement("pi-web-project-tree");
  body.append(tree);
  const focusEntry = vi.fn(() => true);
  Object.assign(tree, { focusEntry });
  expect(tree).not.toBeInstanceOf(second.ProjectTree);
  expect(second.focusProjectTree(body)).toBe(true);
  expect(focusEntry).toHaveBeenCalledOnce();
});

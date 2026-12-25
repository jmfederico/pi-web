// @vitest-environment happy-dom

import { afterEach, expect, it, vi } from "vitest";
import { readSectionHeights } from "./sectionHeights.js";

const legacyKey = "pi-web:navigation-section-sizes:v1";
const heightsKey = "pi-web:standard-sidebar:section-heights:v1";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

it.each(["{", "null", "[]", "42", '{"version":2,"projects":120}'])("ignores malformed or unsupported heights: %s", (raw) => {
  localStorage.setItem(heightsKey, raw);
  expect(readSectionHeights()).toEqual({});
});

it("validates fields independently in the legacy record", () => {
  localStorage.setItem(legacyKey, '{"version":1,"projects":12,"workspaces":"240"}');
  expect(readSectionHeights()).toEqual({ projects: 44 });
});

it("defaults to content sizing when browser storage is unavailable", () => {
  vi.spyOn(window, "localStorage", "get").mockImplementation(() => { throw new Error("Storage blocked"); });
  expect(readSectionHeights()).toEqual({});
});

import { describe, expect, it } from "vitest";
import { normalizeSessionDisplayName } from "./sessionDisplayName";

describe("session display names", () => {
  it("trims a name and collapses the whitespace a single-line row cannot show", () => {
    expect(normalizeSessionDisplayName("Release   notes ")).toBe("Release notes");
    expect(normalizeSessionDisplayName("line one\nline two")).toBe("line one line two");
    expect(normalizeSessionDisplayName("\ttabbed\u00a0name\u3000")).toBe("tabbed name");
    expect(normalizeSessionDisplayName("two\u0000controls\u007f")).toBe("two controls");
  });

  it("reports names that cannot be stored as a label", () => {
    expect(normalizeSessionDisplayName("")).toBeUndefined();
    expect(normalizeSessionDisplayName(" \n\t ")).toBeUndefined();
    expect(normalizeSessionDisplayName(undefined)).toBeUndefined();
    expect(normalizeSessionDisplayName(42)).toBeUndefined();
  });

  it("keeps every other character, including Unicode names and markdown-like text", () => {
    expect(normalizeSessionDisplayName(" Переименование сессий ")).toBe("Переименование сессий");
    expect(normalizeSessionDisplayName("feat(ui): rename `tabs`?")).toBe("feat(ui): rename `tabs`?");
  });
});

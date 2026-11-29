import { describe, expect, it } from "vitest";
import { normalizeSessionDisplayName } from "./sessionDisplayName";

describe("session display names", () => {
  it("trims the edges without rewriting the name's interior", () => {
    expect(normalizeSessionDisplayName("\tRelease   notes\u3000")).toBe("Release   notes");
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

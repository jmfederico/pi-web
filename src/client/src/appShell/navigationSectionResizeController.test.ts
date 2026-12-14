import { describe, expect, it } from "vitest";
import { navigationSectionHeightFromDrag, navigationSectionHeightFromKeyboard } from "./navigationSectionResizeController";

describe("navigation section resize helpers", () => {
  it("grows downwards and clamps upward dragging to the minimum", () => {
    expect(navigationSectionHeightFromDrag(200, 100, 150)).toBe(250);
    expect(navigationSectionHeightFromDrag(200, 100, -100)).toBe(44);
    expect(navigationSectionHeightFromDrag(200, 100, 10000)).toBe(10100);
  });

  it("supports arrow keys, larger steps and Home without inventing an End maximum", () => {
    expect(navigationSectionHeightFromKeyboard(200, "ArrowDown")).toBe(224);
    expect(navigationSectionHeightFromKeyboard(200, "ArrowUp")).toBe(176);
    expect(navigationSectionHeightFromKeyboard(200, "ArrowDown", { largeStep: true })).toBe(272);
    expect(navigationSectionHeightFromKeyboard(200, "ArrowUp", { largeStep: true })).toBe(128);
    expect(navigationSectionHeightFromKeyboard(50, "ArrowUp")).toBe(44);
    expect(navigationSectionHeightFromKeyboard(200, "Home")).toBe(44);
    expect(navigationSectionHeightFromKeyboard(200, "End")).toBeUndefined();
    expect(navigationSectionHeightFromKeyboard(200, "Enter")).toBeUndefined();
  });
});

import { describe, expect, it } from "vitest";
import { createSocketPayloadLimiter } from "./webSocketPayloadLimit.js";

describe("socket payload limit adapters", () => {
  it("tightens ws receiver limits when the receiver API is available", () => {
    const receiver = { _maxPayload: 1024 };
    createSocketPayloadLimiter(false)({ _receiver: receiver }, 128);
    expect(receiver._maxPayload).toBe(128);
  });

  it.each([undefined, null])("allows a missing Bun native receiver (%s)", (receiver) => {
    expect(() => { createSocketPayloadLimiter(true)({ _receiver: receiver }, 128); }).not.toThrow();
    expect(() => { createSocketPayloadLimiter(false)({ _receiver: receiver }, 128); }).toThrow("cannot apply");
  });

  it("reports when Node receiver controls cannot be changed", () => {
    expect(() => { createSocketPayloadLimiter(false)({ _receiver: Object.freeze({ _maxPayload: 1024 }) }, 128); }).toThrow("cannot apply");
  });
});

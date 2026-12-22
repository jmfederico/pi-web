import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { handoffReason, handoffTokensEnv, loadHandoffTokens, relayConfigPath } from "./handoffLimit.js";

describe("handoffReason", () => {
  it.each([
    // Without a limit: half of small windows, a flat reserve, then 85% of large ones.
    { contextWindow: 32_768, limit: undefined, at: 16_384, reason: "window" },
    { contextWindow: 200_000, limit: undefined, at: 167_232, reason: "window" },
    { contextWindow: 1_000_000, limit: undefined, at: 850_000, reason: "window" },
    { contextWindow: 1_000_000, limit: 250_000, at: 250_000, reason: "limit" },
    // A limit above the window rule never delays the handoff.
    { contextWindow: 200_000, limit: 250_000, at: 167_232, reason: "window" },
  ])("hands off a $contextWindow window with limit $limit at $at", ({ contextWindow, limit, at, reason }) => {
    expect(handoffReason({ tokens: at - 1, contextWindow }, limit)).toBeUndefined();
    expect(handoffReason({ tokens: at, contextWindow }, limit)).toBe(reason);
  });
});

describe("loadHandoffTokens", () => {
  let agentDir: string;
  beforeEach(async () => {
    agentDir = await mkdtemp(join(tmpdir(), "relay-limit-"));
    await mkdir(dirname(relayConfigPath(agentDir)));
  });
  afterEach(() => rm(agentDir, { recursive: true, force: true }));
  const save = (text: string) => writeFile(relayConfigPath(agentDir), text);

  it("has no limit when the file is missing", () => {
    expect(loadHandoffTokens(agentDir, {})).toBeUndefined();
  });

  it.each(["", "{}", '{"handoffTokens":null}', '{"handoffTokens":""}'])("has no limit for %j", async (text) => {
    await save(text);
    expect(loadHandoffTokens(agentDir, {})).toBeUndefined();
  });

  it.each(["{", "[]", "250000", '{"handoffTokens":0}', '{"handoffTokens":1.5}', '{"handoffTokens":"250000"}', '{"handofTokens":250000}'])(
    "rejects %j and names the file", async (text) => {
      await save(text);
      expect(() => loadHandoffTokens(agentDir, {})).toThrow(relayConfigPath(agentDir));
    });

  it("prefers a supplied environment value over the file", async () => {
    await save('{"handoffTokens":250000}');
    expect(loadHandoffTokens(agentDir, {})).toBe(250_000);
    expect(loadHandoffTokens(agentDir, { [handoffTokensEnv]: "" })).toBe(250_000);
    expect(loadHandoffTokens(agentDir, { [handoffTokensEnv]: "400000" })).toBe(400_000);
    expect(() => loadHandoffTokens(agentDir, { [handoffTokensEnv]: "lots" })).toThrow(handoffTokensEnv);
  });
});

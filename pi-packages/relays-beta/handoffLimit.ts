import { readFileSync } from "node:fs";
import { join } from "node:path";

export const handoffTokensEnv = "PI_WEB_RELAY_HANDOFF_TOKENS";

export function relayConfigPath(agentDir: string): string {
  return join(agentDir, "relays-beta", "config.json");
}

function parseHandoffTokens(value: unknown, source: string): number | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) {
    throw new Error(source + " must be a positive whole number of tokens.");
  }
  return value;
}

/** The configured limit, or undefined to use only the context-window rule. */
export function loadHandoffTokens(agentDir: string, env: NodeJS.ProcessEnv = process.env): number | undefined {
  const override = env[handoffTokensEnv]?.trim() ?? "";
  if (override !== "") return parseHandoffTokens(Number(override), handoffTokensEnv);

  const path = relayConfigPath(agentDir);
  let text: string;
  try {
    // Synchronous so a Relay cannot be paused between reading its state and acting on the limit.
    text = readFileSync(path, "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
    throw error;
  }
  if (text.trim() === "") return undefined;
  let config: unknown;
  try {
    config = JSON.parse(text);
  } catch (error) {
    throw new Error(path + " is not valid JSON.", { cause: error });
  }
  if (typeof config !== "object" || config === null || Array.isArray(config)) throw new Error(path + " must contain a JSON object.");
  const unknownField = Object.keys(config).find((key) => key !== "handoffTokens");
  if (unknownField !== undefined) throw new Error(path + " has an unknown field: " + unknownField + ".");
  return parseHandoffTokens("handoffTokens" in config ? config.handoffTokens : undefined, "handoffTokens in " + path);
}

/** Why a leg should hand off now, if it should. A limit can only bring the handoff forward. */
export function handoffReason(usage: { tokens: number; contextWindow: number }, limit: number | undefined): "window" | "limit" | undefined {
  // Leave room for packet edits and tool results, including on smaller models.
  const reserve = Math.min(usage.contextWindow / 2, Math.max(32_768, usage.contextWindow * 0.15));
  if (usage.tokens >= usage.contextWindow - reserve) return "window";
  return limit !== undefined && usage.tokens >= limit ? "limit" : undefined;
}

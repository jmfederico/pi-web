import { afterEach, expect, it } from "vitest";
import example from "../../../../examples/transcript-renderer-plugin/src/index";
import type { PluginActivationContextV6, TranscriptToolEntry, TranscriptMessageEntry } from "../../../plugin-api";
import { adaptPublicPlugin } from "./publicContext";
import { PluginRegistry } from "./registry";
import { resolveTranscriptToolRenderer } from "./transcriptRenderers";

const registries: PluginRegistry[] = [];
afterEach(async () => { await Promise.all(registries.splice(0).map((registry) => registry.dispose())); });

async function renderers() {
  // Exercise example payload validation through production resolution; browser tests own mounting.
  const registry = new PluginRegistry();
  registries.push(registry);
  await registry.register({ id: "example", plugin: adaptPublicPlugin({
    ...example,
    // Its stylesheet URL is file: here and covered by the browser fixture.
    activate: (context: PluginActivationContextV6) => ({ contributions: { transcriptRenderers: example.activate(context).contributions.transcriptRenderers } }),
  }) });
  const registered = registry.getTranscriptRenderers("local");
  const message = registered.find((renderer) => renderer.target === "custom-message");
  if (message?.target !== "custom-message") throw new Error("Missing example message renderer");
  const scope = { machineId: "local", sessionId: "synthetic" };
  const input = { scope, signal: new AbortController().signal, fail: (error: unknown) => { throw error; } };
  return {
    tool: (entry: TranscriptToolEntry) => resolveTranscriptToolRenderer(entry.toolName, registered, () => undefined, scope)?.render({ ...input, entry }),
    message: (entry: TranscriptMessageEntry) => message.render({ ...input, entry }),
  };
}

it("delegates other tool names without rendering a checks card", async () => {
  const { tool } = await renderers();
  expect(tool({ toolName: "another_tool", status: "success", details: { checks: [] } })).toBeUndefined();
});

it("renders missing in-flight details, but declines missing or malformed completed check results", async () => {
  const { tool } = await renderers();
  for (const status of ["pending", "running"] as const) expect(tool({ toolName: "example_checks", status })).toBeDefined();
  expect(tool({ toolName: "example_checks", status: "success" })).toBeUndefined();
  for (const details of [null, { checks: "invalid" }, { checks: [{ name: "", status: "passed" }] },
    { checks: [{ name: "Lint", status: "unknown" }] }, { checks: [], durationMs: -1 },
    { checks: [{ name: "Lint", status: "passed", durationMs: Infinity }] }]) {
    expect(tool({ toolName: "example_checks", status: "running", details })).toBeUndefined();
  }
});

it("accepts empty and structured results without requiring command arguments or output", async () => {
  const { tool } = await renderers();
  expect(tool({ toolName: "example_checks", status: "success", details: { checks: [] } })).toBeDefined();
  expect(tool({ toolName: "example_checks", status: "error", args: "not JSON", details: {
    checks: [{ name: "Contract", status: "failed", durationMs: 12 }], durationMs: 12,
  } })).toBeDefined();
});

it("declines malformed task notices and accepts both declared producer statuses", async () => {
  const { message } = await renderers();
  for (const details of [undefined, { title: " ", status: "completed", summary: "Done" },
    { title: "Build", status: "running", summary: "Working" }, { title: "Build", status: "failed" }]) {
    expect(message({ customType: "example.task-notice", content: "Original notice", details })).toBeUndefined();
  }
  for (const status of ["completed", "failed"]) expect(message({ customType: "example.task-notice", content: "Original notice",
    details: { title: "Build", status, summary: "Synthetic notice" } })).toBeDefined();
});

// @vitest-environment happy-dom
import { html } from "lit";
import { Renderer } from "marked";
import { expect, it, vi } from "vitest";
import type { PiWebPluginV6, PluginCallbackHelpers, PluginContributionsV6, TranscriptToolRendererInputV6 } from "../../../plugin-api";
import * as backendTransport from "../api/pluginBackends";
import { testCallbackHost } from "./callbackHost.testSupport";
import { loadExternalPlugins } from "./external";
import { PluginRegistry } from "./registry";
import { resolveTranscriptToolRenderer } from "./transcriptRenderers";

async function register(registry: PluginRegistry, id: string, contributions: PluginContributionsV6, machineId?: string) {
  const entry: PiWebPluginV6 = { apiVersion: 6, name: "Renderers", activate: () => ({ contributions }) };
  const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(JSON.stringify({
    lifecycleVersion: 2, terminalMode: "recovery-disabled",
    plugins: [{ id, module: `./${id}.js`, ...(machineId === undefined ? {} : { machineSpecific: true, backendRevision: `${id}-r1`, pairedRequestVersion: 1 }) }],
  })));
  try {
    const result = await loadExternalPlugins(undefined, {
      ...(machineId === undefined ? {} : { machineId }), moduleLoader: () => Promise.resolve({ default: entry }),
    });
    expect(result.failures).toEqual([]);
    expect((await registry.registerBatch(result.registrations)).failures).toEqual([]);
  } finally { fetch.mockRestore(); }
}

it("checks live machine eligibility for explicit lookups and retained session commands", async () => {
  const host = testCallbackHost();
  const resolveFiles = vi.spyOn(host, "resolveFiles");
  const prompt = vi.spyOn(host, "prompt");
  let activeMachine = "local";
  const registry = new PluginRegistry({ callbackHost: host, isContributionEnabled: (_id, machine) => machine === activeMachine });
  const capture = vi.fn<(helpers: PluginCallbackHelpers) => void>();
  try {
    await register(registry, "probe", { syntaxHighlighters: [{
      id: "grammar", languages: ["demo"], highlight({ helpers }) { capture(helpers); return []; },
    }] });
    await registry.syntaxHighlighting.highlight({ machineId: "local", language: "demo", text: "x", signal: new AbortController().signal });
    const helpers = capture.mock.calls[0]?.[0];
    if (helpers === undefined) throw new Error("Missing callback helpers");
    const target = { machineId: "blocked", projectId: "project", workspaceId: "workspace" };
    await expect(helpers.filesFor(target)).rejects.toThrow(/unavailable on the requested machine/);
    expect(() => helpers.promptFor({ ...target, sessionId: "session" })).toThrow(/unavailable on the requested machine/);
    expect(resolveFiles).not.toHaveBeenCalled();
    expect(prompt).not.toHaveBeenCalled();
    const sessions = helpers.machine?.sessions;
    if (sessions === undefined) throw new Error("Missing session helpers");
    activeMachine = "other";
    const fetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Unexpected request"));
    try {
      await expect(sessions.archive({ projectId: "project", workspaceId: "workspace", sessionId: "session" })).rejects.toThrow(/unavailable on the requested machine/);
      expect(fetch).not.toHaveBeenCalled();
    } finally { fetch.mockRestore(); }
  } finally { await registry.dispose(); }
});

it("binds formatter callbacks to the selected engine or grammar without inferring workspace authority", async () => {
  const registry = new PluginRegistry();
  const grammar = vi.fn<(helpers: PluginCallbackHelpers) => void>();
  const markdown = vi.fn<(phase: string, helpers: PluginCallbackHelpers) => void>();
  try {
    await register(registry, "format", {
      markdownExtensions: [{
        id: "notice", level: "inline",
        start(source, { helpers }) { markdown("start", helpers); return source.includes("^note^") ? source.indexOf("^note^") : undefined; },
        tokenize(source, { helpers }) { markdown("tokenize", helpers); return source.startsWith("^note^") ? { raw: "^note^", text: "Note" } : undefined; },
        render(_token, { helpers }) { markdown("render", helpers); return "<strong>Note</strong>"; },
      }],
      syntaxHighlighters: [{
        id: "grammar", languages: ["demo"], highlight({ helpers }) { grammar(helpers); return [{ from: 0, to: 1, kind: "literal" }]; },
      }],
    });
    const source = "A ^note^";
    for (const machineId of ["remote", "remote", "local"]) {
      const engine = registry.getChatContentRendering(machineId).markdown;
      expect(engine.parse(source, new Renderer(), (output) => output).html).toContain("<strong>Note</strong>");
    }
    expect(new Set(markdown.mock.calls.map(([phase]) => phase))).toEqual(new Set(["start", "tokenize", "render"]));
    const remoteCalls = markdown.mock.calls.filter(([, helpers]) => helpers.target.machineId === "remote");
    expect(remoteCalls.filter(([phase]) => phase === "render")).toHaveLength(1);
    expect(new Set(remoteCalls.map(([, helpers]) => helpers)).size).toBe(1);
    expect(remoteCalls[0]?.[1].target).toEqual({ machineId: "remote" });
    expect(remoteCalls[0]?.[1].prompt).toBeUndefined();

    const controller = new AbortController();
    const input = { machineId: "remote", language: "demo", text: "x", filePath: "/misleading/workspace/x", signal: controller.signal };
    expect(await registry.syntaxHighlighting.highlight(input)).toEqual([{ from: 0, to: 1, kind: "literal" }]);
    const helpers = grammar.mock.calls[0]?.[0];
    expect(helpers?.target).toEqual({ machineId: "remote" });
    expect(helpers?.files).toBeUndefined();
    controller.abort();
    expect(helpers?.signal.aborted).toBe(true);
  } finally { await registry.dispose(); }
});

it("uses conversation scope in tool selection and rebinds helpers across a wrapper's downstream render", async () => {
  const registry = new PluginRegistry();
  const request = vi.spyOn(backendTransport, "requestPairedPluginBackend").mockResolvedValue(null);
  const resolved = vi.fn<(helpers: PluginCallbackHelpers) => void>();
  const mounted = new Map<string, TranscriptToolRendererInputV6>();
  try {
    for (const id of ["outer", "inner"]) {
      await register(registry, id, { transcriptRenderers: [{ id: "tool", target: "tool", resolve(_name, next, { helpers }) {
          resolved(helpers);
          const downstream = next();
          return { render(input) { mounted.set(id, input); return html`${downstream?.render(input)}`; } };
      } }] }, "remote");
    }
    const scope = { machineId: "remote", projectId: "project", workspaceId: "workspace", sessionId: "conversation" };
    const renderer = resolveTranscriptToolRenderer("read", registry.getTranscriptRenderers("remote"), () => undefined, scope);
    expect(resolved).toHaveBeenCalledTimes(2);
    expect(resolved.mock.calls.map(([helpers]) => helpers.target)).toEqual([scope, scope]);
    expect(mounted.size).toBe(0);
    const controller = new AbortController();
    expect(renderer?.render({ scope, signal: controller.signal, fail: vi.fn(), entry: { toolName: "read", status: "pending" } })).toBeDefined();
    for (const id of ["outer", "inner"]) {
      const input = mounted.get(id);
      if (input?.helpers.machine.backend === undefined) throw new Error(`Missing ${id}'s backend`);
      expect(input.helpers.target).toEqual(scope);
      expect(input).not.toHaveProperty("backend");
      await input.helpers.machine.backend.forScope({ kind: "machine" }).request?.("read", null);
    }
    expect(request.mock.calls.map(([target]) => target.pluginId)).toEqual(["outer", "inner"]);
    controller.abort();
    expect([...mounted.values()].every(({ helpers }) => helpers.signal.aborted)).toBe(true);
    expect(resolved.mock.calls.every(([helpers]) => !helpers.signal.aborted)).toBe(true);
  } finally {
    request.mockRestore();
    await registry.dispose();
  }
});

// @vitest-environment happy-dom
import { html } from "lit";
import { Renderer } from "marked";
import { expect, it, vi } from "vitest";
import type { PiWebPluginV6, PluginActivationContextV6, PluginCallbackHelpers, PluginContributionsV6, TranscriptToolRendererInput, TranscriptToolRendererInputV6 } from "../../../plugin-api";
import * as backendTransport from "../api/pluginBackends";
import { initialAppState } from "../appState";
import { PluginBrowserSessionsHost } from "./browserSessions";
import { BROWSER_PLUGIN_API_V6_MINOR } from "./browserPluginVersion";
import { testCallbackHost } from "./callbackHost.testSupport";
import { loadExternalPlugins } from "./external";
import { adaptPublicPlugin } from "./publicContext";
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
  const resolveWorkspace = vi.spyOn(host, "resolveWorkspace");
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
    await expect(helpers.for(target)).rejects.toMatchObject({ name: "PluginHelperError", code: "unavailable" });
    await expect(helpers.for({ machineId: "local", workspaceId: "workspace" })).rejects.toThrow(TypeError);
    expect(resolveWorkspace).not.toHaveBeenCalled();
    expect(prompt).not.toHaveBeenCalled();
    const sessions = helpers.machine?.sessions;
    if (sessions === undefined) throw new Error("Missing session helpers");
    activeMachine = "other";
    const fetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Unexpected request"));
    try {
      await expect(sessions.archive({ projectId: "project", workspaceId: "workspace", sessionId: "session" })).rejects.toMatchObject({ code: "unavailable" });
      expect(fetch).not.toHaveBeenCalled();
    } finally { fetch.mockRestore(); }
  } finally { await registry.dispose(); }
});

it("clears a retained browser session subscription on machine departure without exposing unavailable data", async () => {
  const state = initialAppState();
  state.selectedWorkspace = { id: "work", projectId: "project", path: "/work", label: "Work", isMain: true, effectiveConfig: {} };
  let machineId = "local";
  let eligible = true;
  const unread = new Set<string>();
  const browser = new PluginBrowserSessionsHost(() => ({ state, machineId, unread, loading: false, labelRevision: 0 }));
  const registry = new PluginRegistry({
    callbackHost: { ...testCallbackHost(), browserSessions: browser.forPlugin.bind(browser) },
    isContributionEnabled: (_id, machine) => eligible && machine === machineId,
  });
  const capture = vi.fn<(helpers: PluginCallbackHelpers) => void>();
  try {
    await register(registry, "probe", { syntaxHighlighters: [{
      id: "grammar", languages: ["demo"], highlight({ helpers }) { capture(helpers); return []; },
    }] });
    await registry.syntaxHighlighting.highlight({ machineId: "local", language: "demo", text: "x", signal: new AbortController().signal });
    const sessions = capture.mock.calls[0]?.[0].machine?.sessions.browser;
    if (sessions === undefined) throw new Error("Missing browser session helpers");
    expect(sessions.getSnapshot()?.workspace.workspaceId).toBe("work");
    const notify = vi.fn();
    sessions.subscribe(notify);
    machineId = "remote";
    browser.notifyChanged();
    expect(notify).toHaveBeenCalledExactlyOnceWith(undefined);
    machineId = "local";
    eligible = false;
    browser.notifyChanged();
    expect(notify).toHaveBeenCalledTimes(1);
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

it("lets a v6 tool wrapper forward its input to a v5 renderer that still expects scope and signal", async () => {
  const registry = new PluginRegistry();
  const downstream = vi.fn<(input: TranscriptToolRendererInput) => void>();
  try {
    await register(registry, "wrapper", { transcriptRenderers: [{ id: "tool", target: "tool", resolve(_name, next) {
      const inner = next();
      return { render: (input) => html`${inner?.render(input)}` };
    } }] });
    await registry.register({ id: "legacy", plugin: adaptPublicPlugin({ apiVersion: 5, name: "Legacy", activate: () => ({ contributions: {
      transcriptRenderers: [{ id: "tool", target: "tool", resolve: () => ({ render(input) { downstream(input); return html`Legacy`; } }) }],
    } }) }) });
    const scope = { machineId: "local", sessionId: "conversation" };
    const controller = new AbortController();
    const entry = { toolName: "read", status: "success" as const };
    resolveTranscriptToolRenderer("read", registry.getTranscriptRenderers("local"), () => undefined, scope)
      ?.render({ scope, signal: controller.signal, fail: vi.fn(), entry });
    const input = downstream.mock.calls[0]?.[0];
    expect(input).toMatchObject({ scope, entry });
    controller.abort();
    expect(input?.signal.aborted).toBe(true);
  } finally { await registry.dispose(); }
});

it("offers activation helpers only once the plugin is running", async () => {
  const registry = new PluginRegistry({ callbackHost: testCallbackHost() });
  let activation: PluginActivationContextV6 | undefined;
  let during: Promise<unknown> | undefined;
  await registry.register({ id: "background", plugin: adaptPublicPlugin({ apiVersion: 6, name: "Background", activate(context) {
    activation = context;
    during = Promise.all([{}, { machineId: "local" }].map((target) => context.helpersFor(target).catch((error: unknown) => error)));
    return { contributions: {} };
  } } satisfies PiWebPluginV6) });
  if (activation === undefined) throw new Error("Plugin did not activate");
  expect(await during).toMatchObject([{ code: "unavailable" }, { code: "unavailable" }]);
  expect((await activation.helpersFor({})).machine).toBeUndefined();
  expect(activation.apiMinor).toBe(BROWSER_PLUGIN_API_V6_MINOR);
  const helpers = await activation.helpersFor({ machineId: "local" });
  expect(helpers.machine.catalog.machineId).toBe("local");
  await registry.dispose();
  expect(helpers.signal.aborted).toBe(true);
  await expect(activation.helpersFor({ machineId: "local" })).rejects.toMatchObject({ name: "AbortError" });
});

it("rejects a plugin that needs a newer minor before running it", async () => {
  const registry = new PluginRegistry();
  const activate = vi.fn(() => ({ contributions: {} }));
  const plugin = (minApiMinor: number) => adaptPublicPlugin({ apiVersion: 6, minApiMinor, name: "Newer", activate });
  try {
    for (const minor of [BROWSER_PLUGIN_API_V6_MINOR + 1, -1, 0.5]) {
      await expect(registry.register({ id: "newer", plugin: plugin(minor) })).rejects.toThrow(/browser API 6\.|minApiMinor/);
    }
    expect(activate).not.toHaveBeenCalled();
    await registry.register({ id: "newer", plugin: plugin(BROWSER_PLUGIN_API_V6_MINOR) });
    expect(activate).toHaveBeenCalledOnce();
  } finally { await registry.dispose(); }
});

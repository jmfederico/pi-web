// @vitest-environment happy-dom
import { html, render } from "lit";
import { expect, it, vi } from "vitest";
import { LocalizationService } from "../../../src/client/src/localization/service.js";
import { loadExternalPlugins } from "../../../src/client/src/plugins/external.js";
import { PluginRegistry } from "../../../src/client/src/plugins/registry.js";
import plugin from "./pi-web-plugin.js";

it("registers the Relay panel with host localization enabled", async () => {
  const registry = new PluginRegistry({ localization: new LocalizationService() });
  vi.stubGlobal("fetch", () => Promise.resolve(Response.json({
    lifecycleVersion: 2, terminalMode: "recovery-disabled",
    plugins: [{ id: "relays-beta", module: "./relay.js" }],
  })));
  try {
    const { registrations: [registration], failures } = await loadExternalPlugins("https://pi.example.test/manifest.json", {
      moduleLoader: () => Promise.resolve({ default: plugin }),
    });
    expect(failures).toEqual([]);
    if (registration === undefined) throw new Error("Missing Relay registration");
    await registry.register(registration);
    expect(registry.getWorkspacePanels()).toContainEqual(expect.objectContaining({
      id: "relays-beta:workspace.relays", title: "Relays (beta)",
    }));
  } finally {
    vi.unstubAllGlobals();
    await registry.dispose();
  }
});

it("marks legs and terminal checkpoints outside collapsed activity without replacing the report", () => {
  const signal = new AbortController().signal;
  const { contributions } = plugin.activate({
    apiVersion: 5, pluginId: "relays-beta", runtimePluginId: "relays-beta", signal, lifetimeSignal: signal, html, svg: html,
  });
  const [start] = contributions.transcriptRenderers;
  if (!start) throw new Error("Missing Relay renderer");
  expect(contributions.transcriptRenderers.map((item) => item.target)).toEqual(["custom-message"]);
  const context = { signal, scope: { machineId: "local", sessionId: "demo" }, fail: (error: unknown) => { throw error; } };
  const details = { kind: "relay-beta.v1", name: "catalog-smoke", phase: "active", leg: 1 };
  const container = document.createElement("div");
  const message = { customType: start.customType, content: "Bootstrap" };
  render(start.render({ ...context, entry: { ...message, details } }), container);
  expect(container.textContent).toContain("Leg 1");
  expect(container.textContent).toContain(details.name);
  expect(start.render({ ...context, entry: message })).toBeUndefined();
  for (const [phase, label] of [["blocked", "Relay needs help"], ["complete", "Relay complete"]] as const) {
    const entry = { ...message, content: "Checkpoint report", details: { ...details, phase } };
    render(start.render({ ...context, entry }), container);
    expect(container.textContent).toContain(label);
    expect(container.textContent).toContain(entry.content);
  }
});

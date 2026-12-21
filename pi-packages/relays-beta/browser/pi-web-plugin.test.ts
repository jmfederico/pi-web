// @vitest-environment happy-dom
import { html, render } from "lit";
import { expect, it } from "vitest";
import plugin from "./pi-web-plugin.js";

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

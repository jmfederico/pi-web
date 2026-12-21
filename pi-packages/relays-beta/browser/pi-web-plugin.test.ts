// @vitest-environment happy-dom
import { html, render } from "lit";
import { expect, it } from "vitest";
import plugin from "./pi-web-plugin.js";

it("marks legs and terminal checkpoints outside collapsed activity without replacing the report", () => {
  const signal = new AbortController().signal;
  const { contributions } = plugin.activate({
    apiVersion: 5, pluginId: "relays-beta", runtimePluginId: "relays-beta", signal, lifetimeSignal: signal, html, svg: html,
  });
  const start = contributions.transcriptRenderers.find((item) => item.target === "custom-message");
  const tool = contributions.transcriptRenderers.find((item) => item.target === "tool");
  const checkpoint = tool?.resolve("relay_checkpoint", () => undefined);
  if (!start || !checkpoint) throw new Error("Missing Relay renderer");
  expect(checkpoint.placement).toBe("standalone");
  const context = { signal, scope: { machineId: "local", sessionId: "demo" }, fail: (error: unknown) => { throw error; } };
  const details = { kind: "relay-beta.v1", name: "catalog-smoke", phase: "active", leg: 1 };
  const container = document.createElement("div");
  const message = { customType: start.customType, content: "Bootstrap" };
  render(start.render({ ...context, entry: { ...message, details } }), container);
  expect(container.textContent).toContain("Leg 1");
  expect(container.textContent).toContain(details.name);
  expect(start.render({ ...context, entry: message })).toBeUndefined();
  const entry = { toolName: "relay_checkpoint", status: "success" as const, details: { ...details, leg: 2 } };
  render(checkpoint.render({ ...context, entry }), container);
  expect(container.textContent).toContain("Leg 2");
  expect(checkpoint.render({ ...context, entry: { ...entry, status: "error" } })).toBeUndefined();
  for (const [phase, label] of [["blocked", "Relay needs help"], ["complete", "Relay complete"]] as const) {
    render(checkpoint.render({ ...context, entry: { ...entry, details: { ...details, phase } } }), container);
    expect(container.textContent.trim()).toBe(label);
  }
  expect(checkpoint.render({ ...context, entry: { ...entry, details: { ...details, phase: "unknown" } } })).toBeUndefined();
});

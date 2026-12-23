// @vitest-environment happy-dom
import { html, render } from "lit";
import { expect, it, vi } from "vitest";
import { initialAppState } from "../appState";
import { renderComposerRegions } from "./composerRegions";
import { conversationDisplay } from "./conversationDisplay";
import { PluginRegistry } from "./registry";

it("only exposes immutable display snapshots for the selected live conversation", () => {
  const state = initialAppState();
  const target = { machineId: "local", sessionId: "one" };
  const { value } = conversationDisplay(() => state);
  const session = { id: "one", cwd: "/repo", path: "", created: "", modified: "", messageCount: 0, firstMessage: "" };
  state.selectedSession = session;
  state.extensionDisplay = [{ key: "task", placement: "status", text: "Checking" }];
  const snapshot = value.read(target);
  expect(snapshot).toEqual(state.extensionDisplay);
  expect(Object.isFrozen(snapshot)).toBe(true);
  expect(Object.isFrozen(snapshot[0])).toBe(true);
  expect(value.read({ ...target, machineId: "remote" })).toEqual([]);
  state.selectedSession = { ...session, id: "two" };
  expect(value.read(target)).toEqual([]);
  state.selectedSession = { ...session, archived: true };
  expect(value.read(target)).toEqual([]);
  state.selectedSession = session;
  state.extensionDisplay = [];
  expect(value.read(target)).toEqual([]);
});

it("scopes regions to the enabled plugin and resets their DOM on conversation switches", async () => {
  let enabled = true;
  const registry = new PluginRegistry({ isContributionEnabled: () => enabled });
  const host = document.createElement("div");
  const show = (sessionId: string) => render(renderComposerRegions(registry.getComposerRegions("remote"), { machineId: "remote", sessionId }), host);
  try {
    await registry.register({
      id: "remote-tools", machineId: "remote", machineSpecific: true, sourcePluginId: "tools",
      plugin: { apiVersion: 5, name: "Tools", activate: () => ({ contributions: { composerRegions: [
        { id: "tools", placement: "above", render: ({ sessionId }) => html`<details><summary>${sessionId}</summary></details>` },
      ] } }) },
    });
    expect(registry.getComposerRegions("local")).toEqual([]);
    show("one");
    const details = host.querySelector("details");
    if (details === null) throw new Error("Missing region");
    details.open = true;
    show("two");
    expect(host.querySelector("details")?.open).toBe(false);
    enabled = false;
    show("two");
    expect(host.textContent).toBe("");
  } finally {
    await registry.dispose();
  }
  enabled = true;
  expect(registry.getComposerRegions("remote")).toEqual([]);
});

it("keeps other composer contributions visible when a renderer throws", () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  try {
    const host = document.createElement("div");
    render(renderComposerRegions([
      { id: "broken", placement: "above", render() { throw new Error("render failed"); } },
      { id: "working", placement: "below", render: () => html`Working` },
    ], { machineId: "local", sessionId: "one" }), host);
    expect(host.textContent).toBe("Working");
  } finally {
    warn.mockRestore();
  }
});

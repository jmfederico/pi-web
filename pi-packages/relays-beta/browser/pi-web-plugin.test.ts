// @vitest-environment happy-dom
import type { FileTreeResponse, WorkspacePanelContextV5 } from "@jmfederico/pi-web/plugin-api";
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

it("opens deep-linked packets omitted from a partial root listing on launch and query change", async () => {
  const signal = new AbortController().signal;
  const { contributions } = plugin.activate({
    apiVersion: 5, pluginId: "relays-beta", runtimePluginId: "relays-beta", signal, lifetimeSignal: signal, html, svg: html,
  });
  const [panel] = contributions.workspacePanels;
  if (!panel) throw new Error("Missing Relay panel");
  const root = ".pi-web/relays";
  const readFile = vi.fn((path: string) => Promise.resolve({
    path, content: path, encoding: "utf8" as const, size: path.length, modifiedAt: "", truncated: false, binary: false,
  }));
  const listFiles = (path: string): Promise<FileTreeResponse> => Promise.resolve({
    path, scannedAt: "", truncated: path === root,
    entries: path === root ? [{ name: "first", path: root + "/first", type: "directory" }]
      : [{ name: "status.md", path: path + "/status.md", type: "file" }],
  });
  const unexpected = () => { throw new Error("Unexpected panel operation"); };
  const unused = () => Promise.reject(new Error("Unexpected panel operation"));
  const reader = { list: unused, get: unused };
  const container = document.createElement("div");
  const context: WorkspacePanelContextV5 = {
    machine: { id: "local", name: "Local", kind: "local" },
    workspace: { id: "repo", projectId: "repo", path: "/repo", label: "Repo", isMain: true },
    files: { listFiles, readFile, writeFile: unused, deleteFile: unused, moveFile: unused },
    catalog: { version: 1, machineId: "local", projects: reader, workspaces: reader, sessions: reader },
    navigate: unused, prompt: { insertText: unexpected, getText: () => "", getSelection: () => null },
    terminal: { open: unexpected, runCommand: unused },
    host: { requestRender: () => { render(panel.render(context), container); } },
    navigation: { version: 1, contributionId: panel.id, query: { relay: "z-active" }, set: unexpected },
  };
  render(panel.render(context), container);
  for (const packet of ["z-active", "another-omitted"]) {
    if (!context.navigation) throw new Error("Missing panel navigation");
    context.navigation = { ...context.navigation, query: { relay: packet } };
    render(panel.render(context), container);
    await vi.waitFor(() => {
      const path = root + "/" + packet + "/status.md";
      expect(readFile).toHaveBeenLastCalledWith(path);
      expect(container.querySelector("article")?.textContent).toContain(path);
      expect(container.querySelector("select")?.value).toBe(packet);
    });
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

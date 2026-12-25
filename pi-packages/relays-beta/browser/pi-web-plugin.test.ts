// @vitest-environment happy-dom
import { machineHelpers, workspaceHelpers } from "../../../test-fixtures/pluginHelpers.js";
import type { FileTreeResponse, WorkspacePanelContextV6 } from "@jmfederico/pi-web/plugin-api";
import { html, render } from "lit";
import { expect, it, vi } from "vitest";
import { createPluginLocalization } from "../../../src/client/src/plugins/localization.js";
import { LocalizationService } from "../../../src/client/src/localization/service.js";
import type { ContentRenderingBoundary } from "../../../src/client/src/components/ContentRenderingBoundary.js";
import { settleDeferredContent, useDeferredContent } from "../../../src/client/src/formatting/deferredContent.testSupport.js";
import { loadExternalPlugins } from "../../../src/client/src/plugins/external.js";
import { PluginRegistry } from "../../../src/client/src/plugins/registry.js";
import plugin from "./pi-web-plugin.js";

useDeferredContent();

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
    apiVersion: 6, selection: { getSnapshot: () => ({}), subscribe: () => () => undefined }, pluginId: "relays-beta", runtimePluginId: "relays-beta", signal, lifetimeSignal: signal, html, svg: html,
    localization: createPluginLocalization(new LocalizationService(), "relays-beta", "relays-beta", signal),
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
  const container = document.createElement("div");
  const context: WorkspacePanelContextV6 = {
    machine: { id: "local", name: "Local", kind: "local" },
    workspace: { id: "repo", projectId: "repo", path: "/repo", label: "Repo", isMain: true },
    helpers: {
      ...workspaceHelpers("relays-beta", { machineId: "local", projectId: "repo", workspaceId: "repo" }, signal, { listFiles, readFile }),
      requestRender: () => { render(panel.render(context), container); },
    },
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

it("marks legs and formats terminal checkpoint reports as Markdown without replacing the report", async () => {
  const registry = new PluginRegistry();
  const signal = new AbortController().signal;
  const activation = plugin.activate({
    apiVersion: 6, selection: { getSnapshot: () => ({}), subscribe: () => () => undefined }, pluginId: "relays-beta", runtimePluginId: "relays-beta", signal, lifetimeSignal: signal, html, svg: html,
    localization: createPluginLocalization(new LocalizationService(), "relays-beta", "relays-beta", signal),
  });
  const [start] = activation.contributions.transcriptRenderers;
  if (!start) throw new Error("Missing Relay renderer");
  expect(activation.contributions.transcriptRenderers.map((item) => item.target)).toEqual(["custom-message"]);
  const scope = { machineId: "remote-1", sessionId: "demo" };
  const context = { signal, scope, helpers: machineHelpers("relays-beta", scope, signal), fail: (error: unknown) => { throw error; } };
  const details = { kind: "relay-beta.v1", name: "catalog-smoke", phase: "active", leg: 1 };
  const container = document.createElement("div");
  document.body.append(container);
  try {
    const message = { customType: start.customType, content: "Bootstrap" };
    // Before start() resolves markdown-rendering, terminal reports still display as plain text.
    for (const [phase, label] of [["blocked", "Relay needs help"], ["complete", "Relay complete"]] as const) {
      const entry = { ...message, content: "Fallback checkpoint report", details: { ...details, phase } };
      render(start.render({ ...context, entry }), container);
      expect(container.textContent).toContain(label);
      expect(container.textContent).toContain(entry.content);
    }

    await registry.register({
      id: "remote-1-highlight", machineId: "remote-1", sourcePluginId: "highlight",
      plugin: {
        apiVersion: 5, name: "Remote highlight",
        activate: () => ({
          contributions: {
            markdownExtensions: [{
              id: "highlight", level: "inline",
              start: (source) => { const i = source.indexOf("=="); return i < 0 ? undefined : i; },
              tokenize: (source) => {
                const match = /^==([^=\n]+)==/u.exec(source);
                return match === null ? undefined : { raw: match[0], text: match[1] ?? "" };
              },
              render: ({ text }) => `<mark>${text}</mark>`,
            }],
          },
        }),
      },
    });
    activation.start({ signal, capabilities: { resolve: (token) => token.parse(registry.markdownRendering) } });

    render(start.render({ ...context, entry: { ...message, details } }), container);
    expect(container.textContent).toContain("Leg 1");
    expect(container.textContent).toContain(details.name);
    expect(container.textContent).not.toContain("Bootstrap");
    expect(start.render({ ...context, entry: message })).toBeUndefined();
    const report = [
      "Split into ==two PRs==.",
      "",
      "| Order | PR |",
      "|---|---|",
      "| 1 | [#1567](https://example.test/pull/1567) |",
      "",
      "**How to merge**",
      "1. Sync `main`.",
      "",
      "<script>alert(1)</script>",
    ].join("\n");
    for (const [phase, label] of [["blocked", "Relay needs help"], ["complete", "Relay complete"]] as const) {
      const entry = { ...message, content: report, details: { ...details, phase } };
      render(start.render({ ...context, entry }), container);
      const boundary = container.querySelector<ContentRenderingBoundary>("pi-web-content-rendering-boundary");
      if (boundary === null) throw new Error("Missing Markdown boundary for Relay report");
      await settleDeferredContent(boundary);
      expect(container.textContent).toContain(label);
      expect(boundary.querySelector("mark")?.textContent).toBe("two PRs");
      expect(boundary.querySelector(".table-scroll table tbody tr")).not.toBeNull();
      const link = boundary.querySelector("a");
      expect(link?.getAttribute("href")).toBe("https://example.test/pull/1567");
      expect(link?.getAttribute("rel")).toBe("noopener noreferrer");
      expect(boundary.querySelector("strong")?.textContent).toBe("How to merge");
      expect(boundary.querySelector("ol li code")?.textContent).toBe("main");
      expect(boundary.querySelector("script")).toBeNull();
    }
  } finally {
    container.remove();
    await registry.dispose();
  }
});

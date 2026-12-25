// @vitest-environment happy-dom

import { html, render, svg } from "lit";
import { afterEach, describe, expect, it, vi } from "vitest";
import { activationServices, workspaceHelpers } from "../../test-fixtures/pluginHelpers";
import type { PluginActivationContextV6, PluginCapability, SessionLabelContextV6, SessionUiMetadata, WorkspacePanelContextV6 } from "@jmfederico/pi-web/plugin-api";
import plugin from "./pi-web-plugin";
import { LocalizationService } from "../../src/client/src/localization/service";
import { createPluginLocalization } from "../../src/client/src/plugins/localization";
import { RELAY_METADATA_NAMESPACE } from "./relayIdentity";

const runtimePluginId = "remote-1:relay-package";
const metadata: SessionUiMetadata = {
  [RELAY_METADATA_NAMESPACE]: { version: 1, packetPath: "custom packets/workflow & notes", relayName: "workflow & notes", leg: "R1-a" },
};

afterEach(() => {
  document.body.replaceChildren();
  localStorage.clear();
  vi.restoreAllMocks();
});

describe("host stylesheet integration capability", () => {
  it("requires host v1 and registers the panel shadow root for shared UI", () => {
    expect(plugin.apiVersion).toBe(6);
    expect(plugin.requires).toHaveLength(1);
    const capability = plugin.requires[0];
    expect(capability).toMatchObject({ pluginId: "pi-web", id: "stylesheet-integration", version: 1 });
    const release = vi.fn();
    const registerRoot = vi.fn(() => release);
    const result = plugin.activate(activationContext());
    const requests: PluginCapability[] = [];
    const resolve = <Value,>(requested: PluginCapability<Value>): Value => {
      requests.push(requested);
      return requested.parse({ registerRoot, createController: vi.fn(), subscribe: vi.fn(() => vi.fn()) });
    };
    result.start({ capabilities: { resolve }, signal: new AbortController().signal });
    expect(requests.map(({ id }) => id)).toEqual(["stylesheet-integration"]);

    const context: WorkspacePanelContextV6 = { ...rowContext(undefined), navigation: { contributionId: "relay:workspace.relays", query: {}, set: vi.fn(), patch: vi.fn() } };
    const host = document.createElement("div");
    document.body.append(host);
    const contribution = result.contributions.workspacePanels[0];
    if (contribution === undefined) throw new Error("Relay panel contribution missing");
    render(contribution.render(context), host);
    const panel = host.querySelector("pi-web-relays-panel");
    expect(panel?.shadowRoot).toBeInstanceOf(ShadowRoot);
    expect(registerRoot).toHaveBeenCalledExactlyOnceWith(panel?.shadowRoot, { sharedUi: true });
    render(null, host);
    expect(release).toHaveBeenCalledOnce();
  });

  it.each([undefined, null, {}, { registerRoot: vi.fn() }, { registerRoot: vi.fn(), createController: vi.fn() }])("rejects an invalid host integration value: %j", (value) => {
    const capability = plugin.requires[0];
    if (capability === undefined) throw new Error("Relay stylesheet integration requirement missing");
    expect(() => capability.parse(value)).toThrow("Stylesheet integration capability v1 requires registerRoot and createController");
  });
});

describe("localized contribution getters", () => {
  it("keeps action, panel, and session labels live with metadata preserved", async () => {
    const service = new LocalizationService({ development: true });
    const lifetime = new AbortController();
    const localization = createPluginLocalization(service, "@jmfederico/pi-relay", runtimePluginId, lifetime.signal);
    const result = plugin.activate({ ...activationContext(), localization });
    const action = result.contributions.actions[0];
    const panel = result.contributions.workspacePanels[0];
    const session = result.contributions.sessionLabels[0];
    const host = document.createElement("div");
    document.body.append(host);
    for (const language of ["en-XA", "ar-XB"]) {
      await service.setPreferences({ language, formatLocale: "en" });
      expect(action?.title).not.toBe("Open Workspace Relays");
      expect(action?.description).toContain(".pi-web/relays");
      expect(action?.group).not.toBe("Workspace");
      expect(panel?.title).not.toBe("Relays");
      render(html`${session?.items(rowContext(metadata)).map((item) => item.render())}`, host);
      expect(host.querySelector("button")?.getAttribute("aria-label")).toContain("workflow & notes");
      expect(host.querySelector("button")?.getAttribute("aria-label")).toContain("R1-a");
      expect(host.querySelector("button")?.textContent.trim()).not.toBe("relay");
    }
    lifetime.abort();
  });
});

describe("Relay session-row contribution", () => {
  it.each([false, true])("opens the exact packet on the row's machine/workspace even after renaming (archived: %s)", (archived) => {
    const contribution = sessionContribution();
    const context = rowContext(metadata, archived);
    context.session = { ...context.session, name: "Renamed conversation" };
    const host = document.createElement("div");
    document.body.append(host);
    // Host row event isolation is owned by SessionList.labels.test.ts; this
    // package test exercises its public contribution and real rendered control.
    render(html`${contribution.items(context).map((item) => item.render())}`, host);

    const indicator = host.querySelector<HTMLButtonElement>("button");
    expect(indicator?.textContent.trim()).toBe("relay");
    expect(indicator?.getAttribute("title")).toBe("custom packets/workflow & notes");
    expect(indicator?.getAttribute("aria-label")).toBe("Open Relay workflow & notes, leg R1-a");
    indicator?.click();

    expect(context.helpers.navigate).toHaveBeenCalledExactlyOnceWith({
      machineId: "remote-1", projectId: "project & 1", workspaceId: "worktree/1", view: "workspace",
      tool: `${runtimePluginId}:workspace.relays`, query: { relay: "custom packets/workflow & notes" },
    }, { mode: "patch" });
    expect(context.helpers.files.listFiles).not.toHaveBeenCalled();
    expect(context.helpers.files.readFile).not.toHaveBeenCalled();
  });

  it.each([
    undefined,
    {},
    { [RELAY_METADATA_NAMESPACE]: { version: 2, packetPath: ".pi-web/relays/workflow", relayName: "workflow", leg: "1" } },
    { [RELAY_METADATA_NAMESPACE]: { version: 1, packetPath: "../workflow", relayName: "workflow", leg: "1" } },
  ] satisfies (SessionUiMetadata | undefined)[])("does not infer membership from a Relay-like title or invalid metadata", (value) => {
    const contribution = sessionContribution();
    const context = rowContext(value);
    expect(contribution.items(context)).toEqual([]);
    expect(context.helpers.files.listFiles).not.toHaveBeenCalled();
  });
});

function activationContext(): PluginActivationContextV6 {
  return {
    apiVersion: 6, ...activationServices, pluginId: "@jmfederico/pi-relay", runtimePluginId, html, svg,
    localization: createPluginLocalization(new LocalizationService(), "@jmfederico/pi-relay", runtimePluginId, new AbortController().signal),
    signal: new AbortController().signal, lifetimeSignal: new AbortController().signal,
  };
}

function sessionContribution() {
  const result = plugin.activate(activationContext());
  const contribution = result.contributions.sessionLabels[0];
  if (contribution === undefined) throw new Error("Relay session contribution missing");
  return contribution;
}

function rowContext(value: SessionUiMetadata | undefined, archived = false) {
  return {
    machine: { id: "remote-1", name: "Remote", kind: "remote" },
    workspace: { id: "worktree/1", projectId: "project & 1", path: "/repo/tree", label: "Feature", isMain: false },
    session: { id: "relay-row", name: "Leg 1 – Relay workflow", cwd: "/repo/tree", ...(value === undefined ? {} : { metadata: value }), archived, pending: false },
    // Deliberately different selection: membership/navigation belongs to this row.
    state: { selectedMachine: { id: "local", name: "Local", kind: "local" } },
    helpers: {
      ...workspaceHelpers(runtimePluginId, {
        machineId: "remote-1", projectId: "project & 1", workspaceId: "worktree/1", sessionId: "relay-row",
      }, new AbortController().signal, { listFiles: vi.fn().mockResolvedValue({ entries: [] }), readFile: vi.fn() }),
      navigate: vi.fn(() => Promise.resolve()),
    },
  } satisfies SessionLabelContextV6;
}

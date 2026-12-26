// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi, type Mock } from "vitest";
import { workspaceHelpers } from "../../test-fixtures/pluginHelpers";
import type { FileContentResponse, FileTreeEntry, FileTreeResponse, StylesheetIntegrationCapabilityV1, WorkspaceFiles, WorkspacePanelContextV6 } from "@jmfederico/pi-web/plugin-api";
import { LocalizationService } from "../../src/client/src/localization/service";
import { createPluginLocalization } from "../../src/client/src/plugins/localization";
import { createRelaysContent, type RelaysContent } from "./relaysLocalization";
import { RELAYS_ROOT, type RelayDiscoveryFiles, type RelayTreeNode } from "./relayDiscovery";
import {
  collapsedAncestorOfSelectedFile,
  defineRelaysPanelElement,
  relaysPanelTagName,
} from "./relaysPanelElement";

interface RelaysPanelTestElement extends HTMLElement {
  content: RelaysContent | undefined;
  context: WorkspacePanelContextV6 | undefined;
  stylesheetIntegration: StylesheetIntegrationCapabilityV1 | undefined;
}

declare global {
  interface HTMLElementTagNameMap {
    "pi-web-relays-panel": RelaysPanelTestElement;
  }
}

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe("host stylesheet integration", () => {
  it("registers shared UI on connect and releases and reacquires it on reconnect", () => {
    defineRelaysPanelElement();
    const panel = document.createElement(relaysPanelTagName);
    const integration = stylesheetIntegrationFake();
    panel.stylesheetIntegration = integration;
    expect(integration.registerRoot).not.toHaveBeenCalled();

    document.body.append(panel);
    expect(integration.registerRoot).toHaveBeenCalledExactlyOnceWith(shadow(panel), { sharedUi: true });
    panel.stylesheetIntegration = integration;
    expect(integration.registerRoot).toHaveBeenCalledTimes(1);

    panel.remove();
    expect(integration.release).toHaveBeenCalledOnce();
    document.body.append(panel);
    expect(integration.registerRoot).toHaveBeenCalledTimes(2);
    expect(integration.registerRoot).toHaveBeenLastCalledWith(shadow(panel), { sharedUi: true });
    panel.remove();
    expect(integration.release).toHaveBeenCalledTimes(2);
  });

  it("replaces or clears a connected integration without replacing regions or controls", async () => {
    const panel = await mountPanel(panelContext(twoRelays()));
    const first = stylesheetIntegrationFake();
    const second = stylesheetIntegrationFake();
    const root = shadow(panel);
    const regions = [root.querySelector(".toolbar"), root.querySelector(".document-tabs"), root.querySelector(".viewer")];
    const tab = activeTab(panel);
    panel.stylesheetIntegration = first;
    expect(first.registerRoot).toHaveBeenCalledExactlyOnceWith(root, { sharedUi: true });
    panel.stylesheetIntegration = second;
    expect(first.release).toHaveBeenCalledOnce();
    expect(second.registerRoot).toHaveBeenCalledExactlyOnceWith(root, { sharedUi: true });
    panel.stylesheetIntegration = undefined;
    expect(second.release).toHaveBeenCalledOnce();
    panel.remove();
    expect(second.release).toHaveBeenCalledOnce();

    expect(root.querySelector(".toolbar")).toBe(regions[0]);
    expect(root.querySelector(".document-tabs")).toBe(regions[1]);
    expect(root.querySelector(".viewer")).toBe(regions[2]);
    expect(activeTab(panel)).toBe(tab);
    expect(tab?.getAttribute("aria-current")).toBe("page");
  });

  it("uses only the latest integration when replaced while disconnected", () => {
    defineRelaysPanelElement();
    const panel = document.createElement(relaysPanelTagName);
    const first = stylesheetIntegrationFake();
    const second = stylesheetIntegrationFake();
    panel.stylesheetIntegration = first;
    panel.stylesheetIntegration = second;
    document.body.append(panel);
    expect(first.registerRoot).not.toHaveBeenCalled();
    expect(first.release).not.toHaveBeenCalled();
    expect(second.registerRoot).toHaveBeenCalledExactlyOnceWith(shadow(panel), { sharedUi: true });
  });
});

function stylesheetIntegrationFake() {
  const release = vi.fn();
  return {
    registerRoot: vi.fn<StylesheetIntegrationCapabilityV1["registerRoot"]>(() => release),
    createController: vi.fn<StylesheetIntegrationCapabilityV1["createController"]>(),
    subscribe: vi.fn<StylesheetIntegrationCapabilityV1["subscribe"]>(),
    release,
  } satisfies StylesheetIntegrationCapabilityV1 & { release: typeof release };
}

describe("localization", () => {
  it("updates live chrome and table labels without reloading or replacing focused controls and content", async () => {
    const service = new LocalizationService({ development: true });
    const lifetime = new AbortController();
    const localization = createPluginLocalization(service, "@jmfederico/pi-relay", "relay", lifetime.signal);
    const content = createRelaysContent(localization);
    const fake = twoRelays();
    fake.addDocument(`${RELAYS_ROOT}/newer/status.md`, "# User content\n\n| Code |\n| --- |\n| `echo test` |");
    const panel = await mountPanel(panelContext(fake));
    panel.content = content;
    const root = shadow(panel);
    const refresh = root.querySelector<HTMLButtonElement>("[data-refresh]");
    refresh?.focus();
    const tab = activeTab(panel);
    const documentNode = root.querySelector(".document");
    const viewer = root.querySelector<HTMLElement>(".viewer");
    if (viewer !== null) viewer.scrollTop = 85;
    const readFile = vi.spyOn(fake.files, "readFile");
    const listFiles = vi.spyOn(fake.files, "listFiles");
    const reads = readFile.mock.calls.length;
    const lists = listFiles.mock.calls.length;
    for (const language of ["en-XA", "ar-XB"]) {
      await service.setPreferences({ language, formatLocale: "en" });
      expect(refresh?.getAttribute("aria-label")).toBe(content.messages.t("refresh"));
      expect(root.querySelector(".document-tabs")?.getAttribute("dir")).toBe(service.direction);
      expect(root.querySelector(".table-scroll")?.getAttribute("aria-label")).toBe(content.messages.t("table"));
      expect(root.activeElement).toBe(refresh);
      expect(activeTab(panel)).toBe(tab);
      expect(root.querySelector(".document")).toBe(documentNode);
      expect(documentNode?.textContent).toContain("User content");
      expect(documentNode?.querySelector("code")?.textContent).toBe("echo test");
      expect(viewer?.scrollTop).toBe(85);
      expect(readFile).toHaveBeenCalledTimes(reads);
      expect(listFiles).toHaveBeenCalledTimes(lists);
    }
    const subscribe = vi.spyOn(service, "subscribe");
    panel.remove();
    const disconnectedLabel = refresh?.getAttribute("aria-label");
    await service.setPreferences({ language: "en", formatLocale: "en" });
    expect(refresh?.getAttribute("aria-label")).toBe(disconnectedLabel);
    document.body.append(panel);
    expect(subscribe).toHaveBeenCalledOnce();
    expect(refresh?.getAttribute("aria-label")).toBe("Refresh");
    expect(activeTab(panel)).toBe(tab);
    lifetime.abort();
  });

  it("escapes translated empty-state text while leaving backend diagnostics unchanged", async () => {
    const service = new LocalizationService({ development: true });
    const lifetime = new AbortController();
    const localization = createPluginLocalization(service, "@jmfederico/pi-relay", "relay", lifetime.signal);
    const content = createRelaysContent(localization);
    localization.registerCatalog({ id: "test", namespace: "plugin:@jmfederico/pi-relay:browser", locale: "de", load: () => Promise.resolve({ noRelays: "'<img src=x onerror=\"bad()\">'", scanFailed: "Scan fehlgeschlagen" }) });
    const fake = workspaceFilesFake();
    const panel = await mountPanel(panelContext(fake));
    panel.content = content;
    await service.setPreferences({ language: "de", formatLocale: "de" });
    expect(viewerText(panel)).toContain('<img src=x onerror="bad()">');
    expect(shadow(panel).querySelector("img")).toBeNull();
    fake.failWith(RELAYS_ROOT, new Error("Could not scan workspace relays."));
    shadow(panel).querySelector<HTMLButtonElement>("[data-refresh]")?.click();
    await flushAsync();
    expect(viewerText(panel)).toContain("Scan fehlgeschlagen");
    expect(shadow(panel).querySelector(".status pre")?.textContent).toBe("Could not scan workspace relays.");
    await service.setPreferences({ language: "ar-XB", formatLocale: "en" });
    expect(shadow(panel).querySelector(".status pre")?.textContent).toBe("Could not scan workspace relays.");
    lifetime.abort();
  });
});

describe("workspace states", () => {
  it("asks for a workspace when no context is set", async () => {
    const panel = await mountPanel();

    expect(shadow(panel).textContent).toContain("Select a workspace.");
  });

  it("explains the relays convention when the workspace has no relays root", async () => {
    // The fake rejects unknown paths with "Path does not exist".
    const panel = await mountPanel(panelContext(workspaceFilesFake()));

    expect(viewerText(panel)).toContain("No relays in this workspace.");
  });

  it("shows the same empty state when the relays root exists but is empty", async () => {
    const fake = workspaceFilesFake();
    fake.addDirectory(RELAYS_ROOT, []);

    const panel = await mountPanel(panelContext(fake));

    expect(viewerText(panel)).toContain("No relays in this workspace.");
  });

  it("surfaces a scan failure with its detail", async () => {
    const fake = workspaceFilesFake();
    fake.failWith(RELAYS_ROOT, new Error("connection lost"));

    const panel = await mountPanel(panelContext(fake));

    const error = shadow(panel).querySelector(".status.error");
    expect(error?.textContent).toContain("Could not scan workspace relays.");
    expect(error?.textContent).toContain("connection lost");
  });
});

describe("single relay", () => {
  it("selects the only relay in the picker and opens its default document", async () => {
    const fake = workspaceFilesFake();
    fake.addDirectory(RELAYS_ROOT, [relayDirectory("only-relay", "2026-02-01T00:00:00.000Z")]);
    fake.addDirectory(`${RELAYS_ROOT}/only-relay`, [
      relayDocument("only-relay", "charter.md"),
      relayDocument("only-relay", "status.md"),
    ]);
    fake.addDocument(`${RELAYS_ROOT}/only-relay/status.md`, "# Status\nAll good.");
    fake.addDocument(`${RELAYS_ROOT}/only-relay/charter.md`, "# Charter");

    const panel = await mountPanel(panelContext(fake));

    const select = picker(panel);
    expect(select?.options).toHaveLength(1);
    expect(select?.value).toBe(`${RELAYS_ROOT}/only-relay`);
    expect(select?.options[0]?.textContent).toBe("only-relay");
    expect(tabNames(panel)).toEqual(["status.md", "charter.md"]);
    expect(activeTab(panel)?.textContent).toBe("status.md");
    expect(documentText(panel)).toContain("All good.");
    expect(fake.readFile).toHaveBeenCalledWith(`${RELAYS_ROOT}/only-relay/status.md`);
  });

  it("escapes filesystem-derived names and paths", async () => {
    const fake = workspaceFilesFake();
    fake.addDirectory(RELAYS_ROOT, [relayDirectory("<img src=x>")]);
    fake.addDirectory(`${RELAYS_ROOT}/<img src=x>`, [relayDocument("<img src=x>", "status.md")]);
    fake.addDocument(`${RELAYS_ROOT}/<img src=x>/status.md`, "safe");

    const panel = await mountPanel(panelContext(fake));

    expect(shadow(panel).querySelector("img")).toBeNull();
    expect(picker(panel)?.options[0]?.textContent).toBe("<img src=x>");
    expect(picker(panel)?.value).toBe(`${RELAYS_ROOT}/<img src=x>`);
  });
});

describe("multiple relays", () => {
  it("pre-selects the most recently modified relay and opens another on picker change", async () => {
    const fake = workspaceFilesFake();
    fake.addDirectory(RELAYS_ROOT, [
      relayDirectory("older", "2026-01-01T00:00:00.000Z"),
      relayDirectory("newer", "2026-03-01T00:00:00.000Z"),
    ]);
    fake.addDirectory(`${RELAYS_ROOT}/newer`, [relayDocument("newer", "status.md")]);
    fake.addDirectory(`${RELAYS_ROOT}/older`, [relayDocument("older", "status.md")]);
    fake.addDocument(`${RELAYS_ROOT}/newer/status.md`, "newer status");
    fake.addDocument(`${RELAYS_ROOT}/older/status.md`, "older status");

    const panel = await mountPanel(panelContext(fake));

    expect(picker(panel)?.value).toBe(`${RELAYS_ROOT}/newer`);
    expect(documentText(panel)).toBe("newer status");

    const select = picker(panel);
    if (select === null) throw new Error("relay picker missing");
    select.value = `${RELAYS_ROOT}/older`;
    select.dispatchEvent(new Event("change", { bubbles: true })); // Real change events bubble; the panel listens at the region container.
    await flushAsync();

    expect(fake.listFiles).toHaveBeenCalledWith(`${RELAYS_ROOT}/older`);
    expect(documentText(panel)).toBe("older status");
  });
});

describe("exact packet navigation", () => {
  it("opens the linked relay instead of the most recently modified one", async () => {
    const fake = twoRelays();
    const panel = await mountPanel(linkedPanelContext(fake, `${RELAYS_ROOT}/older`));

    expect(picker(panel)?.value).toBe(`${RELAYS_ROOT}/older`);
    expect(documentText(panel)).toBe("older status");
    expect(fake.readFile).not.toHaveBeenCalledWith(`${RELAYS_ROOT}/newer/status.md`);
  });

  it.each(["missing", "unavailable"])("opens a custom packet even when default discovery is %s, and preserves it on Refresh", async (rootState) => {
    const fake = workspaceFilesFake();
    if (rootState === "unavailable") fake.failWith(RELAYS_ROOT, new Error("discovery root unreadable"));
    const packetPath = "custom packets/workflow & notes";
    fake.addDirectory(packetPath, [{ name: "status.md", path: `${packetPath}/status.md`, type: "file" }]);
    fake.addDocument(`${packetPath}/status.md`, "custom baton");
    const context = linkedPanelContext(fake, packetPath);
    const panel = await mountPanel(context);

    expect(picker(panel)?.value).toBe(packetPath);
    expect(picker(panel)?.options[0]?.textContent).toBe("workflow & notes");
    expect(documentText(panel)).toBe("custom baton");
    refreshButton(panel).click();
    await flushAsync();
    expect(documentText(panel)).toBe("custom baton");
    expect(fake.listFiles).toHaveBeenCalledWith(packetPath);
    // A new mounted panel restores the same packet from the route.
    const reopened = await mountPanel(context);
    expect(documentText(reopened)).toBe("custom baton");
  });

  it("reports a missing exact target without substituting another relay", async () => {
    const fake = twoRelays();
    const panel = await mountPanel(linkedPanelContext(fake, `${RELAYS_ROOT}/gone`));

    expect(picker(panel)?.value).toBe(`${RELAYS_ROOT}/gone`);
    expect(viewerText(panel)).toContain("This relay no longer exists.");
    expect(fake.readFile).not.toHaveBeenCalled();
  });

  it("surfaces failure reading the exact packet", async () => {
    const fake = twoRelays();
    fake.failWith("custom/blocked", new Error("permission denied"));
    const panel = await mountPanel(linkedPanelContext(fake, "custom/blocked"));

    expect(viewerText(panel)).toContain("Could not list this relay's documents.");
    expect(viewerText(panel)).toContain("permission denied");
    expect(fake.readFile).not.toHaveBeenCalled();
  });

  it.each(["../outside", "/absolute/packet", "custom/../packet", "custom\\packet", "custom/packet\n", ""])("rejects unsafe packet selection without filesystem access: %j", async (path) => {
    const fake = twoRelays();
    const panel = await mountPanel(linkedPanelContext(fake, path));

    expect(viewerText(panel)).toContain("normalized workspace-relative packet directory");
    refreshButton(panel).click();
    await flushAsync();
    expect(viewerText(panel)).toContain("normalized workspace-relative packet directory");
    expect(fake.listFiles).not.toHaveBeenCalled();
    expect(fake.readFile).not.toHaveBeenCalled();
  });

  it("adopts changed route selection in the same workspace and restores the default when cleared", async () => {
    const fake = twoRelays();
    const panel = await mountPanel(linkedPanelContext(fake, `${RELAYS_ROOT}/older`));
    panel.context = linkedPanelContext(fake, `${RELAYS_ROOT}/newer`);
    await flushAsync();
    expect(documentText(panel)).toBe("newer status");

    panel.context = linkedPanelContext(fake, `${RELAYS_ROOT}/older`);
    await flushAsync();
    expect(documentText(panel)).toBe("older status");
    panel.context = linkedPanelContext(fake);
    await flushAsync();
    expect(documentText(panel)).toBe("newer status");
  });

  it("publishes picker selection and avoids a duplicate load when the host adopts it", async () => {
    const fake = twoRelays();
    const context = linkedPanelContext(fake, `${RELAYS_ROOT}/newer`);
    const panel = await mountPanel(context);
    const select = picker(panel);
    if (select === null) throw new Error("relay picker missing");
    fake.listFiles.mockClear();
    select.value = `${RELAYS_ROOT}/older`;
    select.dispatchEvent(new Event("change", { bubbles: true }));
    panel.context = linkedPanelContext(fake, `${RELAYS_ROOT}/older`);
    await flushAsync();

    expect(context.navigation.set).toHaveBeenCalledExactlyOnceWith("relay", `${RELAYS_ROOT}/older`);
    expect(documentText(panel)).toBe("older status");
    expect(fake.listFiles).toHaveBeenCalledExactlyOnceWith(`${RELAYS_ROOT}/older`);
  });

  it("does not overwrite a newer linked packet with a stale document response", async () => {
    const fake = twoRelays();
    const oldContent = await fake.readFile(`${RELAYS_ROOT}/older/status.md`);
    let resolveOld: (value: FileContentResponse) => void = () => { throw new Error("pending read not initialized"); };
    const pendingRead = new Promise<FileContentResponse>((resolve) => { resolveOld = resolve; });
    fake.readFile.mockImplementationOnce(() => pendingRead);
    const panel = await mountPanel(linkedPanelContext(fake, `${RELAYS_ROOT}/older`));
    panel.context = linkedPanelContext(fake, `${RELAYS_ROOT}/newer`);
    await flushAsync();
    expect(documentText(panel)).toBe("newer status");

    resolveOld(oldContent);
    await flushAsync();
    expect(documentText(panel)).toBe("newer status");
  });
});

describe("document tabs", () => {
  it("orders tabs with anchor documents first and loads the clicked tab's document", async () => {
    const fake = workspaceFilesFake();
    fake.addDirectory(RELAYS_ROOT, [relayDirectory("relay")]);
    fake.addDirectory(`${RELAYS_ROOT}/relay`, [
      relayDocument("relay", "notes.md"),
      relayDocument("relay", "log.md"),
      relayDocument("relay", "data.json"),
      relayDocument("relay", "charter.md"),
      relayDocument("relay", "operations.md"),
      relayDocument("relay", "status.md"),
    ]);
    fake.addDocument(`${RELAYS_ROOT}/relay/status.md`, "status body");
    fake.addDocument(`${RELAYS_ROOT}/relay/log.md`, "log body");

    const panel = await mountPanel(panelContext(fake));

    expect(tabNames(panel)).toEqual(["status.md", "charter.md", "operations.md", "log.md", "data.json", "notes.md"]);
    expect(activeTab(panel)?.textContent).toBe("status.md");

    tabNamed(panel, "log.md").click();
    await flushAsync();

    expect(fake.readFile).toHaveBeenCalledWith(`${RELAYS_ROOT}/relay/log.md`);
    expect(activeTab(panel)?.textContent).toBe("log.md");
    expect(documentText(panel)).toBe("log body");
  });

  it("keeps the tab strip mounted with its scroll and focus when switching documents", async () => {
    const fake = workspaceFilesFake();
    fake.addDirectory(RELAYS_ROOT, [relayDirectory("relay")]);
    fake.addDirectory(`${RELAYS_ROOT}/relay`, [
      relayDocument("relay", "notes.md"),
      relayDocument("relay", "log.md"),
      relayDocument("relay", "status.md"),
    ]);
    fake.addDocument(`${RELAYS_ROOT}/relay/status.md`, "status body");
    fake.addDocument(`${RELAYS_ROOT}/relay/log.md`, "log body");

    const panel = await mountPanel(panelContext(fake));
    const strip = tabStrip(panel);
    strip.scrollLeft = 120;
    const logTab = tabNamed(panel, "log.md");

    logTab.click();
    await flushAsync();

    // Switching documents only re-renders the viewer: the strip element and
    // its buttons stay mounted, so scroll position and button identity survive.
    expect(documentText(panel)).toBe("log body");
    expect(tabStrip(panel)).toBe(strip);
    expect(tabStrip(panel).scrollLeft).toBe(120);
    expect(tabNamed(panel, "log.md")).toBe(logTab);
    expect(activeTab(panel)?.textContent).toBe("log.md");
  });

  it("scrolls the viewer back to the top when switching documents", async () => {
    const fake = workspaceFilesFake();
    fake.addDirectory(RELAYS_ROOT, [relayDirectory("relay")]);
    fake.addDirectory(`${RELAYS_ROOT}/relay`, [relayDocument("relay", "log.md"), relayDocument("relay", "status.md")]);
    fake.addDocument(`${RELAYS_ROOT}/relay/status.md`, "status body");
    fake.addDocument(`${RELAYS_ROOT}/relay/log.md`, "log body");

    const panel = await mountPanel(panelContext(fake));
    const viewer = shadow(panel).querySelector("section.viewer");
    if (!(viewer instanceof HTMLElement)) throw new Error("viewer missing");
    viewer.scrollTop = 80;

    tabNamed(panel, "log.md").click();
    await flushAsync();

    expect(documentText(panel)).toBe("log body");
    expect(viewer.scrollTop).toBe(0);
  });

  it("starts a different relay's tab strip at the left edge", async () => {
    const fake = workspaceFilesFake();
    fake.addDirectory(RELAYS_ROOT, [
      relayDirectory("alpha", "2026-01-01T00:00:00.000Z"),
      relayDirectory("beta", "2026-02-01T00:00:00.000Z"),
    ]);
    fake.addDirectory(`${RELAYS_ROOT}/alpha`, [relayDocument("alpha", "status.md")]);
    fake.addDirectory(`${RELAYS_ROOT}/beta`, [relayDocument("beta", "status.md"), relayDocument("beta", "log.md")]);
    fake.addDocument(`${RELAYS_ROOT}/beta/status.md`, "beta status");
    fake.addDocument(`${RELAYS_ROOT}/alpha/status.md`, "alpha status");

    const panel = await mountPanel(panelContext(fake));
    tabStrip(panel).scrollLeft = 120;

    const select = picker(panel);
    if (select === null) throw new Error("relay picker missing");
    select.value = `${RELAYS_ROOT}/alpha`;
    select.dispatchEvent(new Event("change", { bubbles: true })); // Real change events bubble; the panel listens at the region container.
    await flushAsync();

    expect(documentText(panel)).toBe("alpha status");
    expect(tabStrip(panel).scrollLeft).toBe(0);
  });

  it("shows a truncation notice when the open document is truncated", async () => {
    const fake = workspaceFilesFake();
    fake.addDirectory(RELAYS_ROOT, [relayDirectory("relay")]);
    fake.addDirectory(`${RELAYS_ROOT}/relay`, [relayDocument("relay", "log.md")]);
    fake.addDocument(`${RELAYS_ROOT}/relay/log.md`, "partial log", { truncated: true });

    const panel = await mountPanel(panelContext(fake));

    expect(shadow(panel).querySelector(".status.info")?.textContent).toContain("truncated");
    expect(documentText(panel)).toBe("partial log");
  });

  it("explains when a document has no text preview", async () => {
    const fake = workspaceFilesFake();
    fake.addDirectory(RELAYS_ROOT, [relayDirectory("relay")]);
    fake.addDirectory(`${RELAYS_ROOT}/relay`, [relayDocument("relay", "status.md")]);
    fake.addDocument(`${RELAYS_ROOT}/relay/status.md`, "AAAA", { binary: true });

    const panel = await mountPanel(panelContext(fake));

    expect(viewerText(panel)).toContain("Binary file: status.md");
    expect(shadow(panel).querySelector("pre.document")).toBeNull();
  });

  it("explains when the open document vanishes between listing and read", async () => {
    const fake = workspaceFilesFake();
    fake.addDirectory(RELAYS_ROOT, [relayDirectory("relay")]);
    fake.addDirectory(`${RELAYS_ROOT}/relay`, [relayDocument("relay", "status.md")]);
    // No addDocument: the fake readFile rejects with "Path does not exist".

    const panel = await mountPanel(panelContext(fake));

    expect(viewerText(panel)).toContain("This document no longer exists.");
  });

  it("explains when a relay has no documents", async () => {
    const fake = workspaceFilesFake();
    fake.addDirectory(RELAYS_ROOT, [relayDirectory("relay")]);
    fake.addDirectory(`${RELAYS_ROOT}/relay`, []);

    const panel = await mountPanel(panelContext(fake));

    expect(viewerText(panel)).toContain("This relay has no documents yet.");
    expect(tabNames(panel)).toEqual([]);
    expect(fake.readFile).not.toHaveBeenCalled();
  });
});

describe("markdown rendering", () => {
  it("routes .md documents through the Markdown renderer", async () => {
    const fake = workspaceFilesFake();
    fake.addDirectory(RELAYS_ROOT, [relayDirectory("relay")]);
    fake.addDirectory(`${RELAYS_ROOT}/relay`, [relayDocument("relay", "status.md")]);
    fake.addDocument(`${RELAYS_ROOT}/relay/status.md`, "# Status");

    const panel = await mountPanel(panelContext(fake));

    const rendered = shadow(panel).querySelector(".document.markdown");
    expect(rendered).not.toBeNull();
    expect(shadow(panel).querySelector("pre.document")).toBeNull();
    expect(rendered?.querySelector("h1")?.textContent).toBe("Status");
  });

  it("keeps non-markdown documents as escaped preformatted text", async () => {
    const fake = workspaceFilesFake();
    fake.addDirectory(RELAYS_ROOT, [relayDirectory("relay")]);
    fake.addDirectory(`${RELAYS_ROOT}/relay`, [relayDocument("relay", "notes.txt")]);
    fake.addDocument(`${RELAYS_ROOT}/relay/notes.txt`, "# not a heading\n<script>alert('xss')</script>");

    const panel = await mountPanel(panelContext(fake));

    expect(shadow(panel).querySelector(".document.markdown")).toBeNull();
    const pre = shadow(panel).querySelector("pre.document");
    expect(pre?.textContent).toContain("# not a heading");
    expect(shadow(panel).querySelector(".viewer h1")).toBeNull();
    expect(shadow(panel).querySelector(".viewer script")).toBeNull();
  });

});

describe("nested documents", () => {
  it("shows root documents with collapsed folder chips by default", async () => {
    const fake = relayWithNotesFolder();

    const panel = await mountPanel(panelContext(fake));

    expect(stripEntryNames(panel)).toEqual(["status.md", "notes"]);
    const chip = directoryChip(panel, "notes");
    expect(chip.getAttribute("aria-expanded")).toBe("false");
    expect(shadow(panel).querySelector(`button[data-document-path="${RELAYS_ROOT}/relay/notes/topic.md"]`)).toBeNull();
    expect(documentText(panel)).toBe("status body");
  });

  it("expanding a folder wraps its documents in a group", async () => {
    const scrollIntoView = vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(() => undefined);
    const fake = relayWithNotesFolder();

    const panel = await mountPanel(panelContext(fake));
    // A collapsed chip stands alone; expansion wraps it with its children.
    expect(directoryChip(panel, "notes").closest(".directory-group")).toBeNull();

    directoryChip(panel, "notes").click();
    await flushAsync();

    expect(stripEntryNames(panel)).toEqual(["status.md", "notes", "topic.md"]);
    const chip = directoryChip(panel, "notes");
    expect(chip.getAttribute("aria-expanded")).toBe("true");
    expect(chip.getAttribute("title")).toBe("notes");
    const group = chip.closest(".directory-group");
    expect(group).not.toBeNull();
    expect(tabNamed(panel, "topic.md").closest(".directory-group")).toBe(group);
    expect(scrollIntoView).toHaveBeenCalledWith({ inline: "nearest", block: "nearest" });
  });

  it("opens a nested document on click", async () => {
    const fake = relayWithNotesFolder();

    const panel = await mountPanel(panelContext(fake));
    directoryChip(panel, "notes").click();
    await flushAsync();

    tabNamed(panel, "topic.md").click();
    await flushAsync();

    expect(fake.readFile).toHaveBeenCalledWith(`${RELAYS_ROOT}/relay/notes/topic.md`);
    expect(activeTab(panel)?.textContent).toBe("topic.md");
    expect(documentText(panel)).toBe("topic body");
  });

  it("expanding a folder collapses its siblings and their expansions (accordion)", async () => {
    const fake = workspaceFilesFake();
    fake.addDirectory(RELAYS_ROOT, [relayDirectory("relay")]);
    fake.addDirectory(`${RELAYS_ROOT}/relay`, [
      relayDocument("relay", "status.md"),
      relayFolder("relay", "alpha"),
      relayFolder("relay", "beta"),
    ]);
    fake.addDirectory(`${RELAYS_ROOT}/relay/alpha`, [nestedDocument("relay", "alpha/a.md"), relayFolder("relay", "alpha/deep")]);
    fake.addDirectory(`${RELAYS_ROOT}/relay/alpha/deep`, [nestedDocument("relay", "alpha/deep/x.md")]);
    fake.addDirectory(`${RELAYS_ROOT}/relay/beta`, [nestedDocument("relay", "beta/b.md")]);
    fake.addDocument(`${RELAYS_ROOT}/relay/status.md`, "status body");
    fake.addDocument(`${RELAYS_ROOT}/relay/alpha/a.md`, "a body");
    fake.addDocument(`${RELAYS_ROOT}/relay/alpha/deep/x.md`, "x body");
    fake.addDocument(`${RELAYS_ROOT}/relay/beta/b.md`, "b body");

    const panel = await mountPanel(panelContext(fake));
    directoryChip(panel, "alpha").click();
    await flushAsync();
    directoryChip(panel, "deep").click();
    await flushAsync();
    expect(stripEntryNames(panel)).toEqual(["status.md", "alpha", "a.md", "deep", "x.md", "beta"]);
    // Nested groups nest: x.md's group lives inside alpha's group.
    const alphaGroup = directoryChip(panel, "alpha").closest(".directory-group");
    expect(tabNamed(panel, "x.md").closest(".directory-group")?.parentElement).toBe(alphaGroup);

    directoryChip(panel, "beta").click();
    await flushAsync();

    // alpha collapses, and deep's expansion collapses with its parent.
    expect(stripEntryNames(panel)).toEqual(["status.md", "alpha", "beta", "b.md"]);
    expect(directoryChip(panel, "alpha").getAttribute("aria-expanded")).toBe("false");
    expect(directoryChip(panel, "beta").getAttribute("aria-expanded")).toBe("true");
  });

  it("collapsing a folder keeps the open document selected and highlights the folder", async () => {
    const fake = relayWithNotesFolder();
    const panel = await mountPanel(panelContext(fake));
    directoryChip(panel, "notes").click();
    await flushAsync();
    tabNamed(panel, "topic.md").click();
    await flushAsync();
    expect(documentText(panel)).toBe("topic body");

    fake.readFile.mockClear();
    directoryChip(panel, "notes").click();
    await flushAsync();

    // The selection survives the collapse; the nearest collapsed ancestor lights up.
    expect(documentText(panel)).toBe("topic body");
    expect(fake.readFile).not.toHaveBeenCalled();
    expect(activeTab(panel)).toBeNull();
    const chip = directoryChip(panel, "notes");
    expect(chip.classList.contains("contains-active")).toBe(true);
    expect(chip.getAttribute("title")).toBe("Contains the open document");

    directoryChip(panel, "notes").click();
    await flushAsync();

    expect(activeTab(panel)?.textContent).toBe("topic.md");
    expect(directoryChip(panel, "notes").classList.contains("contains-active")).toBe(false);
  });

  it("accordion-collapsing a sibling highlights it when it holds the open document", async () => {
    const fake = workspaceFilesFake();
    fake.addDirectory(RELAYS_ROOT, [relayDirectory("relay")]);
    fake.addDirectory(`${RELAYS_ROOT}/relay`, [
      relayDocument("relay", "status.md"),
      relayFolder("relay", "notes"),
      relayFolder("relay", "assets"),
    ]);
    fake.addDirectory(`${RELAYS_ROOT}/relay/notes`, [nestedDocument("relay", "notes/topic.md")]);
    fake.addDirectory(`${RELAYS_ROOT}/relay/assets`, [nestedDocument("relay", "assets/pic.md")]);
    fake.addDocument(`${RELAYS_ROOT}/relay/status.md`, "status body");
    fake.addDocument(`${RELAYS_ROOT}/relay/notes/topic.md`, "topic body");
    fake.addDocument(`${RELAYS_ROOT}/relay/assets/pic.md`, "pic body");

    const panel = await mountPanel(panelContext(fake));
    directoryChip(panel, "notes").click();
    await flushAsync();
    tabNamed(panel, "topic.md").click();
    await flushAsync();

    directoryChip(panel, "assets").click();
    await flushAsync();

    expect(documentText(panel)).toBe("topic body");
    // Directories sort alphabetically: assets leads notes.
    expect(stripEntryNames(panel)).toEqual(["status.md", "assets", "pic.md", "notes"]);
    expect(containsActiveChip(panel)?.textContent).toBe("notes");
  });

  it("expansion state survives Refresh and is pruned when a folder disappears", async () => {
    const fake = relayWithNotesFolder();
    const panel = await mountPanel(panelContext(fake));
    directoryChip(panel, "notes").click();
    await flushAsync();

    refreshButton(panel).click();
    await flushAsync();

    expect(directoryChip(panel, "notes").getAttribute("aria-expanded")).toBe("true");
    expect(stripEntryNames(panel)).toEqual(["status.md", "notes", "topic.md"]);

    // The notes folder vanishes between scans: the stale expansion is pruned
    // and the selection falls back to the default document.
    fake.addDirectory(`${RELAYS_ROOT}/relay`, [relayDocument("relay", "status.md")]);
    refreshButton(panel).click();
    await flushAsync();

    expect(stripEntryNames(panel)).toEqual(["status.md"]);
    expect(activeTab(panel)?.textContent).toBe("status.md");
  });

  it("switching relays clears expansion state", async () => {
    const fake = workspaceFilesFake();
    fake.addDirectory(RELAYS_ROOT, [
      relayDirectory("first", "2026-02-01T00:00:00.000Z"),
      relayDirectory("second", "2026-01-01T00:00:00.000Z"),
    ]);
    for (const relay of ["first", "second"]) {
      fake.addDirectory(`${RELAYS_ROOT}/${relay}`, [relayDocument(relay, "status.md"), relayFolder(relay, "notes")]);
      fake.addDirectory(`${RELAYS_ROOT}/${relay}/notes`, [nestedDocument(relay, "notes/topic.md")]);
      fake.addDocument(`${RELAYS_ROOT}/${relay}/status.md`, `${relay} status`);
      fake.addDocument(`${RELAYS_ROOT}/${relay}/notes/topic.md`, `${relay} topic`);
    }

    const panel = await mountPanel(panelContext(fake));
    directoryChip(panel, "notes").click();
    await flushAsync();
    expect(stripEntryNames(panel)).toEqual(["status.md", "notes", "topic.md"]);

    const select = picker(panel);
    if (select === null) throw new Error("relay picker missing");
    select.value = `${RELAYS_ROOT}/second`;
    select.dispatchEvent(new Event("change", { bubbles: true }));
    await flushAsync();
    select.value = `${RELAYS_ROOT}/first`;
    select.dispatchEvent(new Event("change", { bubbles: true }));
    await flushAsync();

    expect(directoryChip(panel, "notes").getAttribute("aria-expanded")).toBe("false");
    expect(stripEntryNames(panel)).toEqual(["status.md", "notes"]);
  });

  it("opens the first nested document when the relay root has no files", async () => {
    const fake = workspaceFilesFake();
    fake.addDirectory(RELAYS_ROOT, [relayDirectory("relay")]);
    fake.addDirectory(`${RELAYS_ROOT}/relay`, [relayFolder("relay", "notes")]);
    fake.addDirectory(`${RELAYS_ROOT}/relay/notes`, [
      nestedDocument("relay", "notes/zebra.md"),
      nestedDocument("relay", "notes/charter.md"),
    ]);
    fake.addDocument(`${RELAYS_ROOT}/relay/notes/charter.md`, "charter body");
    fake.addDocument(`${RELAYS_ROOT}/relay/notes/zebra.md`, "zebra body");

    const panel = await mountPanel(panelContext(fake));

    // The default pick reveals its ancestors so the active tab is visible.
    expect(directoryChip(panel, "notes").getAttribute("aria-expanded")).toBe("true");
    expect(tabNames(panel)).toEqual(["charter.md", "zebra.md"]);
    expect(activeTab(panel)?.textContent).toBe("charter.md");
    expect(documentText(panel)).toBe("charter body");
  });

  it("expanding an empty folder shows no group and no children", async () => {
    const fake = workspaceFilesFake();
    fake.addDirectory(RELAYS_ROOT, [relayDirectory("relay")]);
    fake.addDirectory(`${RELAYS_ROOT}/relay`, [relayDocument("relay", "status.md"), relayFolder("relay", "empty")]);
    fake.addDirectory(`${RELAYS_ROOT}/relay/empty`, []);
    fake.addDocument(`${RELAYS_ROOT}/relay/status.md`, "status body");

    const panel = await mountPanel(panelContext(fake));
    directoryChip(panel, "empty").click();
    await flushAsync();

    const chip = directoryChip(panel, "empty");
    expect(chip.getAttribute("aria-expanded")).toBe("true");
    expect(chip.closest(".directory-group")).toBeNull();
    expect(stripEntryNames(panel)).toEqual(["status.md", "empty"]);
  });

  it("keeps focus on the folder chip across the toggle re-render", async () => {
    const fake = relayWithNotesFolder();

    const panel = await mountPanel(panelContext(fake));
    directoryChip(panel, "notes").click();
    await flushAsync();

    // The innerHTML rebuild replaces the clicked button; focus must follow.
    expect(shadow(panel).activeElement).toBe(directoryChip(panel, "notes"));
  });

  it("shows a notice when the relay tree is only partially listed", async () => {
    const fake = workspaceFilesFake();
    fake.addDirectory(RELAYS_ROOT, [relayDirectory("relay")]);
    fake.addDirectory(`${RELAYS_ROOT}/relay`, [relayDocument("relay", "status.md")], { truncated: true });
    fake.addDocument(`${RELAYS_ROOT}/relay/status.md`, "status body");

    const panel = await mountPanel(panelContext(fake));

    expect(viewerText(panel)).toContain("Some nested content is not listed");
    expect(documentText(panel)).toBe("status body");
  });
});

describe("collapsed-ancestor highlight", () => {
  const tree: RelayTreeNode[] = [
    { kind: "file", name: "status.md", path: "relay/status.md", relativePath: "status.md", depth: 0 },
    {
      kind: "directory", name: "notes", path: "relay/notes", relativePath: "notes", depth: 0,
      children: [
        { kind: "file", name: "topic.md", path: "relay/notes/topic.md", relativePath: "notes/topic.md", depth: 1 },
        {
          kind: "directory", name: "inner", path: "relay/notes/inner", relativePath: "notes/inner", depth: 1,
          children: [
            { kind: "file", name: "deep.md", path: "relay/notes/inner/deep.md", relativePath: "notes/inner/deep.md", depth: 2 },
          ],
        },
      ],
    },
  ];

  it("highlights the first collapsed ancestor of the selected file", () => {
    const selected = "relay/notes/inner/deep.md";
    expect(collapsedAncestorOfSelectedFile(tree, selected, new Set())).toBe("relay/notes");
    expect(collapsedAncestorOfSelectedFile(tree, selected, new Set(["relay/notes"]))).toBe("relay/notes/inner");
    expect(collapsedAncestorOfSelectedFile(tree, selected, new Set(["relay/notes", "relay/notes/inner"]))).toBeUndefined();
    expect(collapsedAncestorOfSelectedFile(tree, "relay/gone.md", new Set())).toBeUndefined();
  });
});

describe("refresh and context changes", () => {
  it("re-scans on Refresh while keeping the open relay and document", async () => {
    const fake = workspaceFilesFake();
    fake.addDirectory(RELAYS_ROOT, [
      relayDirectory("alpha", "2026-01-01T00:00:00.000Z"),
      relayDirectory("beta", "2026-02-01T00:00:00.000Z"),
    ]);
    fake.addDirectory(`${RELAYS_ROOT}/alpha`, [relayDocument("alpha", "status.md"), relayDocument("alpha", "log.md")]);
    fake.addDirectory(`${RELAYS_ROOT}/beta`, [relayDocument("beta", "status.md")]);
    fake.addDocument(`${RELAYS_ROOT}/alpha/status.md`, "alpha status");
    fake.addDocument(`${RELAYS_ROOT}/alpha/log.md`, "alpha log");
    fake.addDocument(`${RELAYS_ROOT}/beta/status.md`, "beta status");

    const panel = await mountPanel(panelContext(fake));
    const select = picker(panel);
    if (select === null) throw new Error("relay picker missing");
    select.value = `${RELAYS_ROOT}/alpha`;
    select.dispatchEvent(new Event("change", { bubbles: true })); // Real change events bubble; the panel listens at the region container.
    await flushAsync();
    tabNamed(panel, "log.md").click();
    await flushAsync();
    expect(documentText(panel)).toBe("alpha log");

    fake.listFiles.mockClear();
    fake.readFile.mockClear();
    refreshButton(panel).click();
    await flushAsync();

    expect(fake.listFiles).toHaveBeenCalledWith(RELAYS_ROOT);
    expect(fake.listFiles).toHaveBeenCalledWith(`${RELAYS_ROOT}/alpha`);
    expect(fake.readFile).toHaveBeenCalledWith(`${RELAYS_ROOT}/alpha/log.md`);
    expect(picker(panel)?.value).toBe(`${RELAYS_ROOT}/alpha`);
    expect(activeTab(panel)?.textContent).toBe("log.md");
    expect(documentText(panel)).toBe("alpha log");
  });

  it("does not rescan when the same workspace context is set again, but rescans for a new workspace", async () => {
    const fake = workspaceFilesFake();
    fake.addDirectory(RELAYS_ROOT, [relayDirectory("relay")]);
    fake.addDirectory(`${RELAYS_ROOT}/relay`, [relayDocument("relay", "status.md")]);
    fake.addDocument(`${RELAYS_ROOT}/relay/status.md`, "status");

    const panel = await mountPanel(panelContext(fake));
    const callsAfterMount = fake.listFiles.mock.calls.length;

    panel.context = panelContext(fake);
    await flushAsync();
    expect(fake.listFiles.mock.calls.length).toBe(callsAfterMount);

    panel.context = panelContext(fake, "ws-2");
    await flushAsync();
    expect(fake.listFiles.mock.calls.length).toBeGreaterThan(callsAfterMount);
  });
});

interface WorkspaceFilesFake {
  files: WorkspaceFiles;
  listFiles: Mock<RelayDiscoveryFiles["listFiles"]>;
  readFile: Mock<RelayDiscoveryFiles["readFile"]>;
  addDirectory(path: string, entries: FileTreeEntry[], overrides?: Partial<Pick<FileTreeResponse, "truncated">>): void;
  addDocument(path: string, content: string, overrides?: Partial<FileContentResponse>): void;
  failWith(path: string, error: Error): void;
}

/** In-memory WorkspaceFiles fake: unknown paths reject with "Path does not exist", like the real helper. */
function workspaceFilesFake(): WorkspaceFilesFake {
  const directories = new Map<string, { entries: FileTreeEntry[]; truncated: boolean }>();
  const documents = new Map<string, FileContentResponse>();
  const failures = new Map<string, Error>();
  const listFiles = vi.fn<RelayDiscoveryFiles["listFiles"]>((path) => {
    const failure = failures.get(path);
    if (failure !== undefined) return Promise.reject(failure);
    const directory = directories.get(path);
    if (directory === undefined) return Promise.reject(new Error("Path does not exist"));
    return Promise.resolve({ path, entries: directory.entries, scannedAt: "2026-01-01T00:00:00.000Z", truncated: directory.truncated });
  });
  const readFile = vi.fn<RelayDiscoveryFiles["readFile"]>((path) => {
    const failure = failures.get(path);
    if (failure !== undefined) return Promise.reject(failure);
    const file = documents.get(path);
    if (file === undefined) return Promise.reject(new Error("Path does not exist"));
    return Promise.resolve(file);
  });
  return {
    files: {
      listFiles,
      readFile,
      // The panel is read-only; the mutating helpers exist only to satisfy WorkspaceFiles.
      writeFile: () => Promise.reject(new Error("writeFile not used")),
      deleteFile: () => Promise.reject(new Error("deleteFile not used")),
      moveFile: () => Promise.reject(new Error("moveFile not used")),
    },
    listFiles,
    readFile,
    addDirectory: (path, entries, overrides = {}) => { directories.set(path, { entries, truncated: overrides.truncated ?? false }); },
    addDocument: (path, content, overrides = {}) => {
      documents.set(path, {
        path,
        encoding: "utf8",
        size: content.length,
        modifiedAt: "2026-01-01T00:00:00.000Z",
        content,
        truncated: false,
        binary: false,
        ...overrides,
      });
    },
    failWith: (path, error) => { failures.set(path, error); },
  };
}

function panelContext(fake: WorkspaceFilesFake, workspaceId = "ws-1"): WorkspacePanelContextV6 {
  return {
    machine: { id: "machine-1", name: "Local", kind: "local" },
    workspace: { id: workspaceId, projectId: "project-1", path: "/repo", label: "repo", isMain: true },
    state: {},
    navigation: { contributionId: "relay:workspace.relays", query: {}, set: vi.fn(), patch: vi.fn() },
    helpers: workspaceHelpers("relay", { machineId: "machine-1", projectId: "project-1", workspaceId }, new AbortController().signal, fake.files),
  };
}

function linkedPanelContext(fake: WorkspaceFilesFake, relayPath?: string) {
  return {
    ...panelContext(fake),
    navigation: {
      contributionId: "relay:workspace.relays",
      query: relayPath === undefined ? {} : { relay: relayPath },
      set: vi.fn(), patch: vi.fn(),
    },
  } satisfies WorkspacePanelContextV6;
}

function twoRelays(): WorkspaceFilesFake {
  const fake = workspaceFilesFake();
  fake.addDirectory(RELAYS_ROOT, [
    relayDirectory("older", "2026-01-01T00:00:00.000Z"),
    relayDirectory("newer", "2026-03-01T00:00:00.000Z"),
  ]);
  for (const name of ["older", "newer"]) {
    fake.addDirectory(`${RELAYS_ROOT}/${name}`, [relayDocument(name, "status.md")]);
    fake.addDocument(`${RELAYS_ROOT}/${name}/status.md`, `${name} status`);
  }
  return fake;
}

async function mountPanel(context?: WorkspacePanelContextV6): Promise<RelaysPanelTestElement> {
  defineRelaysPanelElement();
  const panel = document.createElement(relaysPanelTagName);
  document.body.append(panel);
  if (context !== undefined) panel.context = context;
  await flushAsync();
  return panel;
}

/** One macrotask drains the full microtask chain of the panel's immediate-fake scans. */
function flushAsync(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

function relayDirectory(name: string, modifiedAt?: string): FileTreeEntry {
  return { name, path: `${RELAYS_ROOT}/${name}`, type: "directory", ...(modifiedAt === undefined ? {} : { modifiedAt }) };
}

function relayDocument(relayName: string, name: string, modifiedAt?: string): FileTreeEntry {
  return { name, path: `${RELAYS_ROOT}/${relayName}/${name}`, type: "file", ...(modifiedAt === undefined ? {} : { modifiedAt }) };
}

/** Folder inside a relay, addressed by a relay-relative path such as "notes" or "notes/deep". */
function relayFolder(relayName: string, relativePath: string): FileTreeEntry {
  return { name: baseName(relativePath), path: `${RELAYS_ROOT}/${relayName}/${relativePath}`, type: "directory" };
}

/** File inside a relay, addressed by a relay-relative path such as "notes/topic.md". */
function nestedDocument(relayName: string, relativePath: string): FileTreeEntry {
  return { name: baseName(relativePath), path: `${RELAYS_ROOT}/${relayName}/${relativePath}`, type: "file" };
}

function baseName(relativePath: string): string {
  return relativePath.slice(relativePath.lastIndexOf("/") + 1);
}

/** Common fixture: one relay with status.md at the root and notes/topic.md in a subfolder. */
function relayWithNotesFolder(): WorkspaceFilesFake {
  const fake = workspaceFilesFake();
  fake.addDirectory(RELAYS_ROOT, [relayDirectory("relay")]);
  fake.addDirectory(`${RELAYS_ROOT}/relay`, [relayDocument("relay", "status.md"), relayFolder("relay", "notes")]);
  fake.addDirectory(`${RELAYS_ROOT}/relay/notes`, [nestedDocument("relay", "notes/topic.md")]);
  fake.addDocument(`${RELAYS_ROOT}/relay/status.md`, "status body");
  fake.addDocument(`${RELAYS_ROOT}/relay/notes/topic.md`, "topic body");
  return fake;
}

function shadow(panel: RelaysPanelTestElement): ShadowRoot {
  const root = panel.shadowRoot;
  if (root === null) throw new Error("panel has no shadow root");
  return root;
}

function viewerText(panel: RelaysPanelTestElement): string {
  return shadow(panel).querySelector(".viewer")?.textContent ?? "";
}

/** Text of the open document viewer, whether it rendered markdown or a <pre> block. */
function documentText(panel: RelaysPanelTestElement): string | null {
  return shadow(panel).querySelector(".viewer .document")?.textContent.trim() ?? null;
}

function picker(panel: RelaysPanelTestElement): HTMLSelectElement | null {
  const select = shadow(panel).querySelector("select[data-relay-picker]");
  return select instanceof HTMLSelectElement ? select : null;
}

function refreshButton(panel: RelaysPanelTestElement): HTMLElement {
  const button = shadow(panel).querySelector("button[data-refresh]");
  if (!(button instanceof HTMLElement)) throw new Error("refresh button missing");
  return button;
}

function tabStrip(panel: RelaysPanelTestElement): HTMLElement {
  const strip = shadow(panel).querySelector("nav.document-tabs");
  if (!(strip instanceof HTMLElement)) throw new Error("tab strip missing");
  return strip;
}

function tabNames(panel: RelaysPanelTestElement): string[] {
  return [...shadow(panel).querySelectorAll("button[data-document-path]")].map((tab) => tab.textContent);
}

function activeTab(panel: RelaysPanelTestElement): Element | null {
  return shadow(panel).querySelector("button[data-document-path].selected");
}

function tabNamed(panel: RelaysPanelTestElement, name: string): HTMLElement {
  const tab = [...shadow(panel).querySelectorAll("button[data-document-path]")].find((candidate) => candidate.textContent === name);
  if (!(tab instanceof HTMLElement)) throw new Error(`tab "${name}" not found`);
  return tab;
}

/** Labels of every strip entry (file tabs and folder chips) in document order, including grouped children. */
function stripEntryNames(panel: RelaysPanelTestElement): string[] {
  return [...tabStrip(panel).querySelectorAll("button")].map((button) => button.textContent);
}

function directoryChip(panel: RelaysPanelTestElement, name: string): HTMLElement {
  const chip = [...shadow(panel).querySelectorAll("button[data-directory-path]")].find((candidate) => candidate.textContent === name);
  if (!(chip instanceof HTMLElement)) throw new Error(`folder chip "${name}" not found`);
  return chip;
}

function containsActiveChip(panel: RelaysPanelTestElement): HTMLElement | null {
  const chip = shadow(panel).querySelector("button[data-directory-path].contains-active");
  return chip instanceof HTMLElement ? chip : null;
}

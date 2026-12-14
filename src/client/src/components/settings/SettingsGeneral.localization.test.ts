// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { localization } from "../../localization/browser";
import type { PiWebConfigResponse } from "../../api";
import { SettingsGeneralPanel } from "./SettingsGeneralPanel";
import { generalMessages as messages } from "./settingsGeneralMessages";

const releases: (() => void)[] = [];
afterEach(async () => {
  document.body.replaceChildren();
  releases.splice(0).forEach((release) => { release(); });
  await localization.setPreferences({ language: "en", formatLocale: "en" });
  localStorage.clear();
});
function required<T>(value: T | null | undefined): T {
  if (value == null) throw new Error("Expected General settings control");
  return value;
}
const config: PiWebConfigResponse = {
  path: "/raw/<img>/config.json", exists: true, config: { port: 8504 },
  effectiveConfig: { port: 8504, hostAccess: { mode: "restricted", hosts: ["a.local", "b.local", "c.local"] }, pathAccess: { allowedPaths: ["/a", "/b", "/c"] } },
  envOverrides: { host: false, port: false, allowedHosts: true, spawnSessions: false, subsessions: false, sessionMessages: false, askUser: false },
};
async function settle(panel: SettingsGeneralPanel): Promise<void> {
  await panel.updateComplete;
  await panel.renderRoot.querySelector("settings-panel-frame")?.updateComplete;
}
async function mount(page: SettingsGeneralPanel["page"]): Promise<SettingsGeneralPanel> {
  const panel = new SettingsGeneralPanel();
  panel.page = page;
  panel.configResponse = config;
  panel.machineConfigResponse = config;
  panel.targetId = "raw-machine";
  panel.targetLabel = "Raw <img> العربية";
  panel.onReload = vi.fn();
  panel.onReloadMachine = vi.fn();
  panel.onSave = vi.fn();
  panel.onSaveMachineConfig = vi.fn();
  panel.onSetQuietMode = vi.fn();
  document.body.append(panel);
  await settle(panel);
  return panel;
}
function edit(panel: SettingsGeneralPanel, selector: string, value: string): HTMLInputElement | HTMLTextAreaElement {
  const field = required(panel.renderRoot.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector));
  field.value = value;
  field.dispatchEvent(new Event("input", { bubbles: true }));
  return field;
}
function submit(panel: SettingsGeneralPanel): void {
  required(panel.renderRoot.querySelector("form")).dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
}
function notice(panel: SettingsGeneralPanel): string {
  return panel.renderRoot.querySelector("settings-panel-frame")?.shadowRoot?.querySelector(".notice-content")?.textContent ?? "";
}
async function language(panel: SettingsGeneralPanel, language: string): Promise<void> {
  await localization.setPreferences({ language, formatLocale: "ar-EG" });
  await settle(panel);
}

it.each([
  { page: "network", selector: 'input[placeholder="127.0.0.1"]', draft: "draft.local" },
  { page: "files", selector: 'input[placeholder=".pi-web/uploads"]', draft: "Draft <img>" },
  { page: "chat", selector: "#quiet-mode", draft: undefined },
] as const)("updates $page without resetting controls, focus or invoking actions", async ({ page, selector, draft }) => {
  releases.push(localization.registerCatalog({ id: "general-test", namespace: "core.settingsGeneral", locale: "de", load: () => Promise.resolve({ network: "Netzwerk", files: "Dateien", chat: "Chat-Anzeige", host: "Adresse", refresh: "Aktualisieren" }) }));
  const panel = await mount(page);
  const field = draft === undefined ? required(panel.renderRoot.querySelector<HTMLInputElement>(selector)) : edit(panel, selector, draft);
  const roots = page === "files" ? edit(panel, 'textarea[placeholder^="~/SDKs"]', "~/Draft") : undefined;
  field.focus();
  for (const locale of ["de", "en-XA", "ar-XB"]) {
    await language(panel, locale);
    expect(panel.renderRoot.querySelector(selector)).toBe(field);
    expect(panel.shadowRoot?.activeElement).toBe(field);
    if (draft !== undefined) expect(field.value).toBe(draft);
    expect(panel.renderRoot.querySelector("settings-panel-frame")?.heading).toBe(messages.t(page));
    expect(panel.renderRoot.querySelector("settings-panel-frame")?.actionLabel).toBe(messages.t("refresh"));
    if (page === "network") {
      expect(panel.renderRoot.querySelector("form")?.closest("section")?.getAttribute("aria-label")).toBe(messages.t("gatewayAria"));
      expect(panel.renderRoot.textContent).toContain("PI_WEB_ALLOWED_HOSTS");
      expect(panel.renderRoot.textContent).toContain(localization.number(8504));
      expect(panel.renderRoot.textContent).toContain(localization.list(["a.local", "b.local", "c.local"]));
    } else if (page === "files") {
      expect(roots?.value).toBe("~/Draft");
      expect(panel.hasUnsavedMachineChanges).toBe(true);
      expect(panel.renderRoot.textContent).toContain(localization.list(["/a", "/b", "/c"]));
      expect(panel.renderRoot.textContent).toContain(panel.targetLabel);
    }
    if (page !== "chat") expect(panel.renderRoot.querySelector(".ui-settings-detail-value--path")?.textContent).toBe(config.path);
    expect(panel.renderRoot.querySelector("img")).toBeNull();
    for (const callback of [panel.onSave, panel.onSaveMachineConfig, panel.onReload, panel.onReloadMachine, panel.onSetQuietMode]) expect(callback).not.toHaveBeenCalled();
  }
  if (page === "files") {
    // A display label may change with language or a rename; identity owns draft lifetime.
    panel.targetLabel = "Translated target";
    await settle(panel);
    expect(field.value).toBe(draft);
    submit(panel);
    await settle(panel);
    expect(panel.onSaveMachineConfig).toHaveBeenCalledExactlyOnceWith({ uploads: { defaultFolder: draft }, pathAccess: { allowedPaths: ["~/Draft"] } });
  }
});

it.each([
  ["network", 'input[inputmode="numeric"]', "65536", () => messages.t("invalidPort", { min: 1, max: 65535 })],
  ["files", 'textarea[placeholder^="~/SDKs"]', "relative/<img>", () => messages.t("externalPath", { value: "relative/<img>" })],
  ["files", 'input[placeholder=".pi-web/uploads"]', "/absolute", () => messages.t("folderRelative", { field: "upload" })],
  ["files", 'input[placeholder=".pi-web/uploads"]', "../escape", () => messages.t("folderTraversal", { field: "upload" })],
  ["files", 'input[placeholder=".pi-web/attachments"]', "/absolute", () => messages.t("folderRelative", { field: "attachment" })],
  ["files", 'input[placeholder=".pi-web/attachments"]', "../escape", () => messages.t("folderTraversal", { field: "attachment" })],
] as const)("keeps validation provenance on %s for %s %s live without saving", async (page, selector, value, expected) => {
  const panel = await mount(page);
  const field = edit(panel, selector, value);
  submit(panel);
  await settle(panel);
  for (const locale of ["en", "en-XA", "ar-XB"]) {
    await language(panel, locale);
    expect(page === "network" ? notice(panel) : panel.renderRoot.querySelector('[role="alert"]')?.textContent).toBe(expected());
    expect(field.value).toBe(value);
    expect(panel.renderRoot.querySelector("img")).toBeNull();
  }
  expect(panel.onSave).not.toHaveBeenCalled();
  expect(panel.onSaveMachineConfig).not.toHaveBeenCalled();
});

it("updates loading, unavailable and default summaries while retaining parent-owned notices verbatim", async () => {
  const panel = await mount("files");
  panel.configResponse = undefined;
  panel.machineConfigResponse = undefined;
  panel.loading = true;
  panel.machineLoading = true;
  panel.error = "Raw <img> gateway error";
  panel.machineError = "Raw machine error";
  panel.savedMessage = "Raw saved message";
  panel.targetLabel = "";
  await language(panel, "ar-XB");
  expect(panel.renderRoot.textContent).toContain(messages.t("loadingMachine"));
  expect(panel.renderRoot.textContent).toContain(panel.machineError);
  expect(panel.renderRoot.querySelector("settings-panel-frame")?.shadowRoot?.textContent).toContain(messages.t("machineHelp", { target: messages.t("selectedMachine") }));
  panel.machineLoading = false;
  await settle(panel);
  expect(panel.renderRoot.textContent).toContain(messages.t("machineUnavailable"));
  panel.machineConfigResponse = { ...config, effectiveConfig: {} };
  await settle(panel);
  expect(panel.renderRoot.textContent).toContain(messages.t("denied"));

  panel.page = "chat";
  await settle(panel);
  expect(panel.renderRoot.textContent).toContain(messages.t("loadingGateway"));
  panel.loading = false;
  await settle(panel);
  expect(panel.renderRoot.textContent).toContain(messages.t("chatUnavailable"));

  panel.page = "network";
  await settle(panel);
  expect(panel.renderRoot.textContent).toContain(messages.t("gatewayUnavailable"));
  expect(panel.renderRoot.querySelector("settings-panel-frame")?.shadowRoot?.textContent).toContain(panel.error);
  expect(panel.renderRoot.querySelector("settings-panel-frame")?.shadowRoot?.textContent).toContain(panel.savedMessage);
  panel.configResponse = { ...config, effectiveConfig: { hostAccess: { mode: "any" } } };
  await settle(panel);
  expect(panel.renderRoot.textContent).toContain(messages.t("hostAccessAny"));
  expect(panel.renderRoot.textContent).toContain(messages.t("defaultValue", { value: "127.0.0.1" }));
  for (const hosts of [[], undefined]) {
    panel.configResponse = { ...config, effectiveConfig: { ...(hosts === undefined ? {} : { hostAccess: { mode: "restricted", hosts } }) } };
    await settle(panel);
    expect(panel.renderRoot.textContent).toContain(messages.t(hosts === undefined ? "hostAccessUndecided" : "noHosts"));
  }
});

it("retains pending saves and reconnects without discarding edits or repeating effects", async () => {
  const panel = await mount("files");
  let resolve: () => void = () => { throw new Error("Save not started"); };
  panel.onSaveMachineConfig = vi.fn(() => new Promise<void>((done) => { resolve = done; }));
  const selector = 'input[placeholder=".pi-web/uploads"]';
  const folder = edit(panel, selector, "Submitted");
  submit(panel);
  panel.saving = true;
  await language(panel, "ar-XB");
  expect(panel.renderRoot.textContent).toContain(messages.t("saving"));
  expect(folder.value).toBe("Submitted");
  panel.remove();
  await language(panel, "en-XA");
  document.body.append(panel);
  await settle(panel);
  expect(panel.renderRoot.querySelector(selector)).toBe(folder);
  expect(folder.value).toBe("Submitted");
  expect(panel.onSaveMachineConfig).toHaveBeenCalledOnce();
  resolve();
  await settle(panel);
});

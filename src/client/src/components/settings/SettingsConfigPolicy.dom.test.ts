// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { SettingsGeneralPanel } from "./SettingsGeneralPanel";
import { SettingsThemePanel } from "./SettingsThemePanel";
import { SettingsPackagesPanel } from "./SettingsPackagesPanel";
import { SettingsLocalizationPanel } from "./SettingsLocalizationPanel";
import { localization } from "../../localization/browser";
import { configResponse, pluginInfo, pluginsResponse } from "../SettingsDialog.testSupport";

afterEach(() => { document.body.replaceChildren(); localStorage.clear(); vi.restoreAllMocks(); });

function resetButton(panel: HTMLElement, path: string): HTMLButtonElement {
  const button = panel.shadowRoot?.querySelector<HTMLButtonElement>(`button[aria-label="Reset saved override for ${path}"]`);
  if (!button) throw new Error(`Missing reset for ${path}`);
  return button;
}

describe("Settings source, enforcement and reset controls", () => {
  it("shows effective defaults but saves only changed machine fields and resets at the machine scope", async () => {
    const panel = new SettingsGeneralPanel();
    panel.page = "files";
    panel.configResponse = configResponse({ host: "gateway" });
    panel.machineConfigResponse = { ...configResponse({ installationName: "Outside file settings", defaultWorktreeFolder: "/saved", uploads: { defaultFolder: "hidden" } }), effectiveConfig: { installationName: "Outside file settings", defaultWorktreeFolder: "/saved", uploads: { defaultFolder: "enforced" }, attachments: { defaultFolder: "deployed" } }, enforcedSettings: { "/uploads/defaultFolder": "PI_WEB_UPLOADS" }, configSources: { "/attachments/defaultFolder": "defaults" } };
    panel.targetId = "remote";
    panel.onSaveMachineConfig = vi.fn();
    panel.onResetMachine = vi.fn();
    panel.onReset = vi.fn();
    document.body.append(panel);
    await panel.updateComplete;
    const upload = panel.shadowRoot?.querySelector<HTMLInputElement>('input[placeholder=".pi-web/uploads"]');
    expect(upload?.value).toBe("enforced");
    expect(upload?.disabled).toBe(true);
    expect(panel.shadowRoot?.textContent).toContain("PI_WEB_UPLOADS");
    expect(resetButton(panel, "/uploads/defaultFolder").disabled).toBe(true);
    const folder = panel.shadowRoot?.querySelector<HTMLInputElement>('[name="defaultWorktreeFolder"]');
    if (!folder) throw new Error("Missing worktree folder input");
    folder.value = "/changed";
    folder.dispatchEvent(new Event("input"));
    folder.form?.dispatchEvent(new Event("submit", { cancelable: true }));
    expect(panel.onSaveMachineConfig).toHaveBeenCalledExactlyOnceWith({ defaultWorktreeFolder: "/changed" });
    resetButton(panel, "/defaultWorktreeFolder").click();
    expect(panel.onResetMachine).toHaveBeenCalledExactlyOnceWith(["/defaultWorktreeFolder"]);
    expect(panel.onReset).not.toHaveBeenCalled();
  });

  it("edits the machine worktree default without saving inherited values", async () => {
    const panel = new SettingsGeneralPanel();
    panel.page = "files";
    panel.machineConfigResponse = { ...configResponse({}), effectiveConfig: { defaultWorktreeFolder: "../inherited" } };
    panel.onSaveMachineConfig = vi.fn();
    document.body.append(panel);
    await panel.updateComplete;
    const folder = panel.shadowRoot?.querySelector<HTMLInputElement>('input[name="defaultWorktreeFolder"]');
    if (!folder) throw new Error("Missing worktree folder input");
    expect(folder.value).toBe("");
    expect(panel.shadowRoot?.textContent).toContain("../inherited");
    folder.value = "/opt/worktrees";
    folder.dispatchEvent(new Event("input"));
    folder.form?.dispatchEvent(new Event("submit", { cancelable: true }));
    expect(panel.onSaveMachineConfig).toHaveBeenCalledExactlyOnceWith({ defaultWorktreeFolder: "/opt/worktrees" });
  });

  it("locks theme browser and gateway actions and preserves a hidden browser choice", async () => {
    const panel = new SettingsThemePanel();
    panel.configResponse = { ...configResponse({ defaultTheme: { themeId: "saved", auto: false } }), enforcedSettings: { "/defaultTheme": "PI_WEB_DEFAULT_THEME" } };
    panel.hasLocalOverride = true;
    panel.onReset = vi.fn();
    panel.onUseLocal = vi.fn();
    panel.onUseDefault = vi.fn();
    document.body.append(panel);
    await panel.updateComplete;
    const root = panel.shadowRoot;
    expect(root?.textContent).toContain("PI_WEB_DEFAULT_THEME");
    expect(root?.querySelector<HTMLSelectElement>("#theme-picker")?.disabled).toBe(true);
    expect(root?.querySelector<HTMLInputElement>('input[type="checkbox"]')?.disabled).toBe(true);
    expect(root?.querySelector<HTMLButtonElement>("#theme-save")?.disabled).toBe(true);
    const useDefault = root?.querySelector<HTMLButtonElement>("#theme-use-server-default");
    expect(useDefault?.disabled).toBe(true);
    useDefault?.click();
    expect(panel.onUseDefault).not.toHaveBeenCalled();
    expect(panel.hasLocalOverride).toBe(true);

    root?.querySelector<HTMLInputElement>('input[name="theme-scope"][value="server"]')?.click();
    await panel.updateComplete;
    expect(root?.querySelector("#theme-use-server-default")).toBeNull();
    expect(root?.querySelector<HTMLSelectElement>("#theme-picker")?.disabled).toBe(true);
    expect(root?.querySelector<HTMLInputElement>('input[type="checkbox"]')?.disabled).toBe(true);
    expect(root?.querySelector<HTMLButtonElement>("#theme-save")?.disabled).toBe(true);
    expect(resetButton(panel, "/defaultTheme").disabled).toBe(true);
    expect(panel.onReset).not.toHaveBeenCalled();
  });

  it("locks escaped plugin enablement and emits a leaf reset for an editable plugin", async () => {
    const panel = new SettingsPackagesPanel();
    const id = "plugin/~id";
    panel.configResponse = { ...configResponse({ plugins: { [id]: { enabled: false }, editable: { enabled: true } } }), effectiveConfig: { plugins: { [id]: { enabled: true }, editable: { enabled: true } } }, enforcedSettings: { "/plugins/plugin~1~0id/enabled": "PI_WEB_PLUGINS" } };
    panel.pluginsResponse = pluginsResponse([pluginInfo(id, true), pluginInfo("editable", true)]);
    panel.onResetPlugin = vi.fn();
    document.body.append(panel);
    await panel.updateComplete;
    expect(resetButton(panel, "/plugins/plugin~1~0id/enabled").disabled).toBe(true);
    const toggle = panel.shadowRoot?.querySelector<HTMLInputElement>(`input[aria-label="Enable ${id}"]`);
    expect(toggle?.checked).toBe(true);
    expect(toggle?.disabled).toBe(true);
    resetButton(panel, "/plugins/editable/enabled").click();
    expect(panel.onResetPlugin).toHaveBeenCalledExactlyOnceWith("editable");
  });

  it("locks localization fields independently and preserves hidden browser overrides on apply and browser reset", async () => {
    await localization.setPreferenceOverrides({ language: "en", timeZone: "Europe/Paris" });
    const panel = new SettingsLocalizationPanel();
    panel.configResponse = { ...configResponse({}), effectiveConfig: { defaultLocalization: { timeZone: "UTC" } }, enforcedSettings: { "/defaultLocalization/timeZone": "PI_WEB_DEFAULT_LOCALIZATION" } };
    document.body.append(panel);
    await panel.updateComplete;
    const zone = panel.shadowRoot?.querySelector<HTMLInputElement>("#timeZone");
    const region = panel.shadowRoot?.querySelector<HTMLInputElement>("#formatLocale");
    expect(zone?.value).toBe("UTC");
    expect(zone?.disabled).toBe(true);
    if (!region) throw new Error("Missing region input");
    region.value = "de-DE";
    region.dispatchEvent(new Event("input"));
    panel.shadowRoot?.querySelector("form")?.dispatchEvent(new Event("submit", { cancelable: true }));
    await panel.updateComplete;
    expect(localization.preferenceOverrides).toMatchObject({ timeZone: "Europe/Paris", formatLocale: "de-DE" });
    panel.shadowRoot?.querySelector<HTMLButtonElement>('button[type="button"]')?.click();
    await panel.updateComplete;
    expect(localization.preferenceOverrides).toEqual({ timeZone: "Europe/Paris" });
    await localization.setPreferenceOverrides({});
  });

  it("clears folder overrides and saves other machine changes in one update", async () => {
    const panel = new SettingsGeneralPanel();
    panel.page = "files";
    panel.machineConfigResponse = configResponse({ installationName: "Saved", uploads: { defaultFolder: "saved-uploads" }, attachments: { defaultFolder: "saved-attachments" }, defaultWorktreeFolder: "../saved-worktrees", pathAccess: { allowedPaths: ["/saved"] } });
    panel.onSaveMachineConfig = vi.fn();
    document.body.append(panel);
    await panel.updateComplete;
    const root = panel.shadowRoot;
    for (const selector of ['input[placeholder=".pi-web/uploads"]', 'input[placeholder=".pi-web/attachments"]', 'input[name="defaultWorktreeFolder"]']) {
      const input = root?.querySelector<HTMLInputElement>(selector);
      if (!input) throw new Error("Missing folder input");
      input.value = "";
      input.dispatchEvent(new Event("input"));
    }
    const paths = root?.querySelector<HTMLTextAreaElement>("textarea");
    if (!paths) throw new Error("Missing paths input");
    paths.value = "";
    paths.dispatchEvent(new Event("input"));
    root?.querySelector("form")?.dispatchEvent(new Event("submit", { cancelable: true }));
    expect(panel.onSaveMachineConfig).toHaveBeenCalledExactlyOnceWith({ pathAccess: { allowedPaths: [] } }, ["/uploads/defaultFolder", "/attachments/defaultFolder", "/defaultWorktreeFolder"]);
  });

});

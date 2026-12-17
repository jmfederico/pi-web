// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from "vitest";
import { builtInThemeCatalog } from "../../themeCatalog.testSupport";
import { PluginRegistry } from "../../plugins/registry";
import { SettingsThemePanel } from "./SettingsThemePanel";
import { themeMessages as messages } from "./settingsAppearanceMessages";
import { configResponse } from "../SettingsDialog.testSupport";

const registries: PluginRegistry[] = [];
afterEach(async () => {
  document.body.replaceChildren();
  for (const registry of registries.splice(0)) await registry.dispose();
  localStorage.clear();
});

describe("theme settings controls", () => {
  it.each([false, true])("selects the saved theme (catalog delayed: %s)", async (delayed) => {
    const panel = await mountPanel({ preference: { themeId: "themes:graphite", auto: false } }, delayed);
    expect(picker(panel).value).toBe("themes:graphite");
    panel.preference = { themeId: "themes:paper", auto: false };
    await panel.updateComplete;
    expect(picker(panel).value).toBe("themes:paper");
  });

  it("starts in browser scope and switches to each saved value without writing the draft", async () => {
    const useLocal = vi.fn();
    const setDefault = vi.fn();
    const useDefault = vi.fn();
    const panel = await mountPanel({
      preference: { themeId: "themes:classic", auto: true },
      defaultPreference: { themeId: "themes:pi-web-light", auto: false },
      hasLocalOverride: true,
      onUseLocal: useLocal, onSetDefault: setDefault, onUseDefault: useDefault,
    });
    const select = picker(panel);
    const auto = required(panel.renderRoot.querySelector<HTMLInputElement>('input[type="checkbox"]'));
    expect(scope(panel, "browser").checked).toBe(true);
    expect(select.value).toBe("themes:classic");
    expect(auto.checked).toBe(true);
    selectTheme(panel, "themes:graphite");
    auto.click();
    await panel.updateComplete;

    await switchScope(panel, "server");
    expect(picker(panel)).toBe(select);
    expect(select.value).toBe("themes:pi-web-light");
    expect(auto.checked).toBe(false);
    expect(panel.renderRoot.querySelector("#theme-use-server-default")).toBeNull();
    selectTheme(panel, "themes:paper");
    auto.click();
    await panel.updateComplete;
    expect(useLocal).not.toHaveBeenCalled();
    expect(setDefault).not.toHaveBeenCalled();
    expect(useDefault).not.toHaveBeenCalled();
    save(panel).click();
    expect(setDefault).toHaveBeenCalledExactlyOnceWith({ themeId: "themes:paper", auto: true });
    expect(useLocal).not.toHaveBeenCalled();

    await switchScope(panel, "browser");
    expect(select.value).toBe("themes:classic");
    expect(auto.checked).toBe(true);
    selectTheme(panel, "themes:graphite");
    await panel.updateComplete;
    save(panel).click();
    button(panel, "#theme-use-server-default").click();
    expect(useLocal).toHaveBeenCalledExactlyOnceWith({ themeId: "themes:graphite", auto: true });
    expect(setDefault).toHaveBeenCalledOnce();
    expect(useDefault).toHaveBeenCalledOnce();
    await switchScope(panel, "server");
    expect(select.value).toBe("themes:pi-web-light");
    expect(auto.checked).toBe(false);
  });

  it("does not replace a server draft when an unrelated browser value or an unchanged server response arrives", async () => {
    const panel = await mountPanel();
    await switchScope(panel, "server");
    selectTheme(panel, "themes:paper");
    panel.preference = { themeId: "themes:classic", auto: false };
    panel.defaultPreference = { ...panel.defaultPreference };
    await panel.updateComplete;
    expect(picker(panel).value).toBe("themes:paper");
    panel.defaultPreference = { themeId: "themes:pi-web-light", auto: false };
    await panel.updateComplete;
    expect(picker(panel).value).toBe("themes:pi-web-light");
  });

  it("keeps a missing saved theme distinct from the active theme and allows recovery", async () => {
    const panel = await mountPanel({
      preference: { themeId: "custom:missing", auto: false },
      activeThemeId: "themes:classic",
      hasLocalOverride: true,
    });
    const fallbackDetails = {
      [messages.t("activeThemeLabel")]: "PI WEB Classic",
      [messages.t("browserSavedLabel")]: "custom:missing (unavailable)",
    };
    expect(themeDetails(panel)).toMatchObject(fallbackDetails);
    expect(save(panel).disabled).toBe(true);
    const guidance = required(panel.renderRoot.querySelector("#theme-unavailable-help"));
    expect(picker(panel).getAttribute("aria-describedby")).toContain(guidance.id);
    expect(button(panel, "#theme-use-server-default").disabled).toBe(false);
    selectTheme(panel, "themes:pi-web-light");
    await panel.updateComplete;
    expect(panel.renderRoot.querySelector("#theme-unavailable-help")).toBeNull();
    expect(save(panel).disabled).toBe(false);
    expect(themeDetails(panel)).toMatchObject(fallbackDetails);
  });

  it("preserves the draft through catalog loading while allowing the browser override to be cleared", async () => {
    const useLocal = vi.fn();
    const useDefault = vi.fn();
    const panel = await mountPanel({ onUseLocal: useLocal, onUseDefault: useDefault, hasLocalOverride: true });
    selectTheme(panel, "themes:classic");
    const themes = panel.themes;
    panel.catalogLoading = true;
    panel.themes = [];
    await panel.updateComplete;

    const select = picker(panel);
    expect(select.disabled).toBe(true);
    expect(select.value).toBe("themes:classic");
    expect(panel.renderRoot.querySelector("#theme-unavailable-help")).toBeNull();
    expect(required(panel.renderRoot.querySelector<HTMLInputElement>('input[type="checkbox"]')).disabled).toBe(true);
    save(panel).click();
    expect(useLocal).not.toHaveBeenCalled();
    button(panel, "#theme-use-server-default").click();
    expect(useDefault).toHaveBeenCalledOnce();

    panel.themes = themes;
    panel.catalogLoading = false;
    await panel.updateComplete;
    expect(select.disabled).toBe(false);
    expect(select.value).toBe("themes:classic");
    save(panel).click();
    expect(useLocal).toHaveBeenCalledExactlyOnceWith({ themeId: "themes:classic", auto: true });
  });

  it("reports a catalog failure and still allows retry and server reset", async () => {
    const retry = vi.fn();
    const reset = vi.fn();
    const panel = await mountPanel({ catalogError: "Network offline", onRetryCatalog: retry, onReset: reset });
    panel.configResponse = configResponse({ defaultTheme: panel.defaultPreference });
    await switchScope(panel, "server");
    const error = required(panel.renderRoot.querySelector('[role="alert"]'));
    expect(error.textContent).toContain("Network offline");
    expect(picker(panel).disabled).toBe(true);
    expect(save(panel).disabled).toBe(true);
    required(error.querySelector("button")).click();
    button(panel, resetSelector).click();
    expect(retry).toHaveBeenCalledOnce();
    expect(reset).toHaveBeenCalledExactlyOnceWith(["/defaultTheme"]);
    panel.catalogError = "";
    await panel.updateComplete;
    expect(panel.renderRoot.querySelector('[role="alert"]')).toBeNull();
    expect(save(panel).disabled).toBe(false);
  });

  it("locks edits and reset in both scopes when the server enforces its theme", async () => {
    const defaultPreference = { themeId: "themes:pi-web-light", auto: false };
    const panel = await mountPanel({
      configResponse: {
        ...configResponse({ defaultTheme: { themeId: "themes:paper", auto: false } }),
        effectiveConfig: { defaultTheme: defaultPreference },
        enforcedSettings: { "/defaultTheme": "PI_WEB_DEFAULT_THEME" },
      },
      defaultPreference,
      preference: defaultPreference,
      activeThemeId: defaultPreference.themeId,
      hasLocalOverride: true,
      onReset: vi.fn(),
    });
    expect(picker(panel).disabled).toBe(true);
    expect(save(panel).disabled).toBe(true);
    expect(button(panel, "#theme-use-server-default").disabled).toBe(true);
    expect(panel.renderRoot.textContent).toContain("PI_WEB_DEFAULT_THEME");
    expect(panel.renderRoot.textContent).toContain(messages.t("browserOverrideEnforced"));
    expect(themeDetails(panel)).toEqual({
      [messages.t("activeThemeLabel")]: "PI WEB Light",
      [messages.t("serverScope")]: "PI WEB Light",
      [messages.t("serverSavedLabel")]: "Paper",
    });
    await switchScope(panel, "server");
    expect(picker(panel).value).toBe("themes:pi-web-light");
    expect(picker(panel).disabled).toBe(true);
    expect(save(panel).disabled).toBe(true);
    expect(button(panel, resetSelector).disabled).toBe(true);
  });

  it.each(["loading", "saving"] as const)("disables writes while config is %s", async (property) => {
    const panel = await mountPanel({ [property]: true, hasLocalOverride: true });
    expect(picker(panel).disabled).toBe(true);
    expect(save(panel).disabled).toBe(true);
    expect(button(panel, "#theme-use-server-default").disabled).toBe(true);
    await switchScope(panel, "server");
    expect(save(panel).disabled).toBe(true);
  });
});

const resetSelector = 'button[aria-label="Reset saved override for /defaultTheme"]';

async function mountPanel(props: Partial<SettingsThemePanel> = {}, delayed = false): Promise<SettingsThemePanel> {
  const registry = new PluginRegistry();
  registries.push(registry);
  const catalog = builtInThemeCatalog();
  registry.setDeclarativeThemes(catalog.themes, catalog.themePairs);
  const panel = new SettingsThemePanel();
  Object.assign(panel, props);
  if (!delayed) panel.themes = registry.getThemes();
  document.body.append(panel);
  await panel.updateComplete;
  if (delayed) {
    panel.themes = registry.getThemes();
    await panel.updateComplete;
  }
  return panel;
}

function scope(panel: SettingsThemePanel, value: "browser" | "server"): HTMLInputElement {
  return required(panel.renderRoot.querySelector<HTMLInputElement>(`input[name="theme-scope"][value="${value}"]`));
}

async function switchScope(panel: SettingsThemePanel, value: "browser" | "server"): Promise<void> {
  scope(panel, value).click();
  await panel.updateComplete;
}

function selectTheme(panel: SettingsThemePanel, id: string): void {
  const select = picker(panel);
  select.value = id;
  select.dispatchEvent(new Event("change", { bubbles: true }));
}

function picker(panel: SettingsThemePanel): HTMLSelectElement {
  return required(panel.renderRoot.querySelector<HTMLSelectElement>("#theme-picker"));
}

function themeDetails(panel: SettingsThemePanel): Record<string, string> {
  return Object.fromEntries([...panel.renderRoot.querySelectorAll("dt")].map((label) => [
    label.textContent, required(label.nextElementSibling).textContent,
  ]));
}

function save(panel: SettingsThemePanel): HTMLButtonElement {
  return button(panel, "#theme-save");
}

function button(panel: SettingsThemePanel, selector: string): HTMLButtonElement {
  return required(panel.renderRoot.querySelector<HTMLButtonElement>(selector));
}

function required<T extends Element>(element: T | null): T {
  if (element === null) throw new Error("Expected rendered theme control");
  return element;
}

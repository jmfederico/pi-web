import { LocalizationController } from "../../localization/browser";
import { themeMessages as messages } from "./settingsAppearanceMessages";
import { stylesheetIntegrationCapability } from "../../plugins/styles";
import { css, html, LitElement, type PropertyValues, type TemplateResult } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import type { PiWebConfigResponse } from "../../api";
import { enforcedSetting, settingControls, type ResetSettings } from "./settingsConfigUpdate";
import type { QualifiedThemeContribution } from "../../plugins/types";
import { DEFAULT_THEME_PREFERENCE, type ThemePreference } from "../../theme";
import { uiButtonStyles } from "../ui/controlStyles";
import { uiFormStyles } from "../ui/formStyles";
import { uiSettingsStyles } from "../ui/settingsStyles";

type ThemeScope = "browser" | "server";

function samePreference(previous: ThemePreference | undefined, current: ThemePreference): boolean {
  return previous?.themeId === current.themeId && previous.auto === current.auto;
}

@customElement("settings-theme-panel")
export class SettingsThemePanel extends LitElement {
  constructor() {
    super();
    new LocalizationController(this);
    stylesheetIntegrationCapability.createController(this);
  }

  @property({ attribute: false }) configResponse: PiWebConfigResponse | undefined;
  @property({ attribute: false }) onReset?: ResetSettings;
  @property({ attribute: false }) themes: readonly QualifiedThemeContribution[] = [];
  @property({ attribute: false }) preference: ThemePreference = DEFAULT_THEME_PREFERENCE;
  @property({ attribute: false }) defaultPreference: ThemePreference = DEFAULT_THEME_PREFERENCE;
  @property() activeThemeId = "";
  @property({ attribute: false }) serverLabel = "";
  @property({ type: Boolean }) hasLocalOverride = false;
  @property({ type: Boolean }) loading = false;
  @property({ type: Boolean }) saving = false;
  @property({ type: Boolean }) catalogLoading = false;
  @property() catalogError = "";
  @property({ attribute: false }) onRetryCatalog?: () => void;
  @property({ attribute: false }) onUseLocal?: (preference: ThemePreference) => void;
  @property({ attribute: false }) onSetDefault?: (preference: ThemePreference) => void | Promise<void>;
  @property({ attribute: false }) onUseDefault?: () => void;
  @state() private scope: ThemeScope = "browser";
  @state() private draft: ThemePreference = { ...DEFAULT_THEME_PREFERENCE };

  private get enforced(): boolean {
    return enforcedSetting(this.configResponse, "/defaultTheme") !== undefined;
  }

  private scopePreference(scope: ThemeScope): ThemePreference {
    if (this.enforced) return this.configResponse?.effectiveConfig.defaultTheme ?? this.defaultPreference;
    return scope === "browser" ? this.preference : this.defaultPreference;
  }

  private selectScope(scope: ThemeScope): void {
    this.scope = scope;
    this.draft = { ...this.scopePreference(scope) };
  }

  protected override willUpdate(changed: PropertyValues<this>): void {
    const property = this.scope === "browser" ? "preference" : "defaultPreference";
    const enforcementChanged = changed.has("configResponse") &&
      enforcedSetting(changed.get("configResponse"), "/defaultTheme") !== enforcedSetting(this.configResponse, "/defaultTheme");
    if (this.enforced || enforcementChanged || (this.scope === "browser" && changed.has("hasLocalOverride")) ||
      (changed.has(property) && !samePreference(changed.get(property), this[property]))) {
      this.draft = { ...this.scopePreference(this.scope) };
    }
  }

  protected override updated(): void {
    // Select values must be applied after their options have been rendered.
    const select = this.renderRoot.querySelector<HTMLSelectElement>("#theme-picker");
    if (select !== null) select.value = this.draft.themeId;
  }

  override render(): TemplateResult {
    const selectedAvailable = this.themes.some((theme) => theme.id === this.draft.themeId);
    const browser = this.scope === "browser";
    const busy = this.loading || this.saving || this.enforced;
    const pickerDisabled = busy || this.catalogLoading || this.catalogError !== "";
    const selectedUnavailable = !selectedAvailable && !this.catalogLoading && !this.catalogError;
    const server = this.serverLabel.trim();
    const serverScope = server ? messages.t("namedServerScope", { server }) : messages.t("serverScope");
    return html`
      <section class="ui-settings-section" aria-labelledby="theme-heading">
        <header class="ui-settings-heading">
          <h3 id="theme-heading">${messages.t("heading")}</h3>
          <p>${messages.t("description")}</p>
        </header>
        <fieldset class="theme-scope" aria-describedby="theme-scope-help">
          <legend>${messages.t("scopeLegend")}</legend>
          <label class="ui-checkbox-field">
            <input type="radio" name="theme-scope" value="browser" .checked=${browser} @change=${() => { this.selectScope("browser"); }}>
            <span>${messages.t("browserScope")}</span>
          </label>
          <label class="ui-checkbox-field">
            <input type="radio" name="theme-scope" value="server" .checked=${!browser} @change=${() => { this.selectScope("server"); }}>
            <span>${serverScope}</span>
          </label>
        </fieldset>
        <p class="ui-settings-field-note" id="theme-scope-help">${messages.t(browser ? "browserHelp" : "serverHelp")}</p>
        ${this.catalogLoading ? html`<p role="status">${messages.t("catalogLoading")}</p>` : this.catalogError ? html`
          <div role="alert">
            <p>${messages.t("catalogError", { error: this.catalogError })}</p>
            ${this.onRetryCatalog ? html`<button class="ui-button ui-button--action" @click=${() => this.onRetryCatalog?.()}>${messages.t("retryCatalog")}</button>` : null}
          </div>
        ` : null}
        ${this.renderThemeDetails(serverScope, browser)}
        <label class="field ui-form-field">
          <span>${messages.t("heading")}</span>
          <select id="theme-picker" class="ui-input" aria-label=${messages.t("heading")} aria-describedby=${selectedUnavailable ? "theme-unavailable-help theme-scope-help" : "theme-scope-help"} ?disabled=${pickerDisabled} @change=${(event: Event) => {
            if (event.target instanceof HTMLSelectElement) this.draft = { ...this.draft, themeId: event.target.value };
          }}>
            ${!selectedAvailable ? html`<option value=${this.draft.themeId}>${selectedUnavailable ? messages.t("unavailable", { id: this.draft.themeId }) : this.draft.themeId}</option>` : null}
            ${this.themes.map((theme) => html`<option value=${theme.id}>${theme.name}</option>`)}
          </select>
        </label>
        ${selectedUnavailable ? html`<p id="theme-unavailable-help" role="status">${messages.t("unavailableHelp")}</p>` : null}
        <label class="auto-field ui-checkbox-field">
          <input type="checkbox" .checked=${this.draft.auto} ?disabled=${pickerDisabled} @change=${(event: Event) => {
            if (event.target instanceof HTMLInputElement) this.draft = { ...this.draft, auto: event.target.checked };
          }}>
          <span>${messages.t("auto")} <small>${messages.t("autoHelp")}</small></span>
        </label>
        ${!browser || this.enforced ? settingControls(this.configResponse, "/defaultTheme", busy, browser ? undefined : this.onReset) : null}
        <div class="theme-actions ui-settings-actions">
          <button id="theme-save" type="button" class="primary ui-button ui-button--action ui-button--primary" ?disabled=${pickerDisabled || !selectedAvailable} @click=${() => { this.saveDraft(); }}>${messages.t(browser ? "saveBrowser" : "saveServer")}</button>
          ${browser ? html`<button id="theme-use-server-default" type="button" class="ui-button ui-button--action" ?disabled=${busy || !this.hasLocalOverride} @click=${() => this.onUseDefault?.()}>${messages.t("useDefault")}</button>` : null}
        </div>
      </section>
    `;
  }

  private renderThemeDetails(serverScope: string, browser: boolean): TemplateResult {
    const browserOverride = this.hasLocalOverride && !this.enforced;
    const serverDefault = this.scopePreference("server");
    const savedServer = this.configResponse?.config.defaultTheme;
    const hasDistinctSavedServer = savedServer !== undefined && !samePreference(savedServer, serverDefault);
    const showServerDefault = !browser || !browserOverride || hasDistinctSavedServer || !samePreference(this.preference, serverDefault);
    return html`
      <div role="status">
        <dl class="ui-settings-details">
          ${this.activeThemeId ? html`
            <div><dt>${messages.t("activeThemeLabel")}</dt><dd><strong><bdi>${this.themeName(this.activeThemeId)}</bdi></strong></dd></div>
          ` : null}
          ${browserOverride ? html`
            <div><dt>${messages.t("browserSavedLabel")}</dt><dd><bdi>${this.preferenceLabel(this.preference)}</bdi></dd></div>
          ` : null}
          ${showServerDefault ? html`
            <div><dt>${serverScope}</dt><dd><bdi>${this.preferenceLabel(serverDefault)}</bdi></dd></div>
          ` : null}
          ${hasDistinctSavedServer ? html`
            <div><dt>${messages.t("serverSavedLabel")}</dt><dd><bdi>${this.preferenceLabel(savedServer)}</bdi></dd></div>
          ` : null}
        </dl>
        ${this.enforced ? html`
          <p class="ui-settings-field-note">${messages.t(this.hasLocalOverride ? "browserOverrideEnforced" : "browserEnforced")}</p>
        ` : !browserOverride ? html`
          <p class="ui-settings-field-note">${messages.t("browserFollowsServer")}</p>
        ` : null}
      </div>
    `;
  }

  private saveDraft(): void {
    const preference = { ...this.draft };
    if (this.scope === "browser") this.onUseLocal?.(preference);
    else void this.onSetDefault?.(preference);
  }

  private preferenceLabel(preference: ThemePreference): string {
    return messages.t("preferenceValue", { name: this.themeName(preference.themeId), auto: preference.auto ? "yes" : "no" });
  }

  private themeName(id: string): string {
    return this.themes.find((theme) => theme.id === id)?.name ?? (this.catalogLoading || this.catalogError ? id : messages.t("unavailable", { id }));
  }

  static override styles = [uiButtonStyles, uiFormStyles, uiSettingsStyles, css`
    :host { display: block; }
    p { margin: 0; }
    p, small { color: var(--pi-muted); line-height: 1.45; }
    .theme-scope { display: flex; flex-wrap: wrap; column-gap: 16px; border: 0; margin: 0; min-width: 0; padding: 0; }
    .theme-scope legend { padding: 0; color: var(--pi-muted); }
    .theme-scope span { min-width: 0; overflow-wrap: anywhere; }
    .auto-field span { display: grid; gap: 3px; }
  `];
}

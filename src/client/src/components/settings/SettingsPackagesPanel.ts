import { LocalizationController, localization } from "../../localization/browser";
import source from "./settingsPackages.messages";
import { stylesheetIntegrationCapability } from "../../plugins/styles";
import { css, html, LitElement, type TemplateResult } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import type { PiPackageInfo, PiPackageInstallableSuggestion, PiPackageScope, PiPackagesResponse, PiWebConfigResponse, PiWebPluginsResponse } from "../../api";
import { groupSettingsPlugins, settingsPluginRows, SettingsPluginPresentation, settingsPluginStyles, type SettingsPluginRow } from "./settingsPluginPresentation";
import { uiButtonStyles } from "../ui/controlStyles";
import { uiFormStyles } from "../ui/formStyles";
import { uiSettingsStyles } from "../ui/settingsStyles";
import "./SettingsPanelFrame";
import type { SettingsNotice } from "./SettingsPanelFrame";
import { canUpdatePiPackage, isPiPackageOperationPending, normalizePiPackageSource, piPackageSourceValidationMessage, piPackageTargetContext, type PiPackageOperationState, type PiPackageTargetContext, type PiPackageUpdateCheck } from "./piPackageSettings";

export const packagesMessages = localization.registerMessages("core.settingsPackages", source);
const strong = (chunks: readonly unknown[]) => html`<strong>${chunks}</strong>`;
const code = (chunks: readonly unknown[]) => html`<code dir="ltr">${chunks}</code>`;

// Reserved bundled package IDs supply presentation identity, never English text.
function suggestionPresentation(suggestion: PiPackageInstallableSuggestion): { label: string; description: string } {
  switch (suggestion.id) {
    case "@jmfederico/pi-relay": return { label: packagesMessages.t("relayName"), description: packagesMessages.t("relayDescription") };
    case "@jmfederico/pi-web-workflows": return { label: packagesMessages.t("workflowsName"), description: packagesMessages.t("workflowsDescription") };
    default: return suggestion;
  }
}

@customElement("settings-packages-panel")
export class SettingsPackagesPanel extends LitElement {
  constructor() {
    super();
    new LocalizationController(this);
    stylesheetIntegrationCapability.createController(this);
  }

  @property({ attribute: false }) packagesResponse: PiPackagesResponse | undefined;
  @property({ type: Boolean }) loading = false;
  @property({ attribute: false }) operation: PiPackageOperationState | undefined;
  @property({ attribute: false }) targetMachine: PiPackageTargetContext | undefined;
  @property() error = "";
  @property() operationMessage = "";
  @property({ attribute: false }) pluginsResponse: PiWebPluginsResponse | undefined;
  @property({ attribute: false }) configResponse: PiWebConfigResponse | undefined;
  @property({ type: Boolean }) pluginLoading = false;
  @property({ type: Boolean }) saving = false;
  @property({ type: Boolean }) recoveryCommandsSupported = false;
  @property() pluginError = "";
  @property() savedMessage = "";
  @property({ attribute: false }) restartAction: TemplateResult | undefined;
  @property({ attribute: false }) onResetPlugin?: (pluginId: string) => void | Promise<void>;
  @property({ attribute: false }) onTogglePlugin?: (pluginId: string, enabled: boolean) => void | Promise<void>;
  @property({ attribute: false }) onReload?: () => void | Promise<void>;
  @property({ attribute: false }) onInstallPackage?: (source: string) => void | Promise<void>;
  @property({ attribute: false }) onRemovePackage?: (source: string, scope: PiPackageScope) => void | Promise<void>;
  @property({ attribute: false }) onUpdatePackage?: (source: string) => void | Promise<void>;
  @property({ attribute: false }) updateCheck: PiPackageUpdateCheck | undefined;
  @property({ attribute: false }) onCheckUpdates?: () => void | Promise<void>;
  @state() private installSource = "";
  @state() private validationFailed = false;

  override render(): TemplateResult {
    const packages = this.packagesResponse?.packages ?? [];
    const target = this.packageTarget;
    const targetLabel = packagesMessages.t("target", { name: target.name, kind: target.kind });
    const plugins = settingsPluginRows(this.pluginsResponse, this.configResponse);
    const { byPackage, ungrouped } = groupSettingsPlugins(packages, plugins);
    const pluginView = new SettingsPluginPresentation(this, targetLabel);
    return html`
      <settings-panel-frame
        heading=${packagesMessages.t("heading")}
        .description=${html`${packagesMessages.rich("description", { target: targetLabel, strong })}`}
        actionLabel=${packagesMessages.t("refresh")}
        actionTitle=${packagesMessages.t("refreshTitle", { target: targetLabel })}
        .actionDisabled=${this.loading || this.pluginLoading || this.isOperating}
        .notices=${this.panelNotices(pluginView.notices(plugins.length > 0), this.packagesResponse !== undefined || plugins.length > 0)}
        .onAction=${this.onReload}
      >
        <p><a href="https://pi-web.dev/community-plugins" target="_blank" rel="noopener noreferrer">${packagesMessages.t("community")}</a></p>
        ${pluginView.inventoryNote(plugins.length > 0)}
        ${this.packagesResponse === undefined
          ? html`<div class="loading-card ui-settings-summary">${packagesMessages.t(this.loading ? "loading" : "unavailable", { target: targetLabel })}</div>`
          : this.renderPackageList(packages, targetLabel, byPackage, pluginView)}
        ${ungrouped.length === 0 ? null : html`
          <section class="other-plugins ui-settings-section" aria-labelledby="other-plugins-heading">
            <div class="ui-settings-heading"><h3 id="other-plugins-heading">${packagesMessages.t("otherPlugins")}</h3></div>
            <div class="plugin-list ui-settings-list">
              ${ungrouped.map((plugin) => pluginView.renderPlugin(plugin))}
            </div>
          </section>
        `}
        ${this.packagesResponse === undefined ? null : this.renderInstallForm(targetLabel)}
        ${this.renderInstallableKnownPackages(targetLabel)}
        ${pluginView.renderRecoveryCommands()}
      </settings-panel-frame>
    `;
  }

  private panelNotices(pluginNotices: readonly SettingsNotice[], showTrustedCodeWarning: boolean): readonly SettingsNotice[] {
    const notices: SettingsNotice[] = [...pluginNotices];
    if (this.error !== "") {
      notices.push({ type: "error", content: this.error });
    }
    if (this.operationMessage !== "") notices.push({ type: "success", content: this.operationMessage });
    if (showTrustedCodeWarning) {
      notices.push({
        type: "security",
        content: html`${packagesMessages.rich("trusted", { strong })}`,
      });
    }
    return notices;
  }

  private renderInstallableKnownPackages(targetLabel: string): TemplateResult | null {
    const suggestions = this.packagesResponse?.installableKnownPackages ?? [];
    if (suggestions.length === 0) return null;
    return html`
      <section class="known-package-section ui-settings-section" aria-label=${packagesMessages.t("availableAria")}>
        <div class="ui-settings-heading">
          <h3>${packagesMessages.t("available")}</h3>
          <p>${packagesMessages.t("availableHelp", { target: targetLabel })}</p>
        </div>
        <div class="known-package-list ui-settings-list">
          ${suggestions.map((suggestion) => this.renderInstallableKnownPackage(suggestion))}
        </div>
      </section>
    `;
  }

  private renderInstallableKnownPackage(suggestion: PiPackageInstallableSuggestion): TemplateResult {
    const installing = isPiPackageOperationPending(this.operation, "install", suggestion.source);
    const presentation = suggestionPresentation(suggestion);
    return html`
      <article class="known-package-card ui-settings-row">
        <div class="package-main">
          <strong dir="auto">${presentation.label}</strong>
          <small dir="auto">${presentation.description}</small>
        </div>
        <button class="ui-button ui-button--action ui-button--primary" title=${packagesMessages.t("installAria", { name: presentation.label })} aria-label=${packagesMessages.t("installAria", { name: presentation.label })} ?disabled=${this.isOperating} @click=${() => { void this.installKnownPackage(suggestion.source); }}>${packagesMessages.t(installing ? "installing" : "install")}</button>
      </article>
    `;
  }

  private renderInstallForm(targetLabel: string): TemplateResult {
    return html`
      <form class="install-card ui-settings-section" @submit=${(event: Event) => { void this.installPackage(event); }}>
        <label class="ui-form-field" for="package-source">${packagesMessages.t("source")}</label>
        <div class="install-row">
          <input class="ui-input" id="package-source" dir="ltr" aria-describedby="package-source-help package-source-error" aria-invalid=${this.validationFailed ? "true" : "false"} .value=${this.installSource} ?disabled=${this.isOperating} placeholder=${packagesMessages.t("placeholder")} @input=${(event: Event) => { this.updateInstallSource(event); }}>
          <button class="ui-button ui-button--action ui-button--primary" type="submit" title=${packagesMessages.t("installTitle")} ?disabled=${this.isOperating}>${packagesMessages.t(isPiPackageOperationPending(this.operation, "install") ? "installing" : "install")}</button>
        </div>
        <div id="package-source-error" class="field-error" role="alert">${this.validationFailed ? packagesMessages.t("validation") : ""}</div>
        <small id="package-source-help">${packagesMessages.rich("sourceHelp", { target: targetLabel, command: "pi install <source>", code })}</small>
      </form>
    `;
  }

  private renderPackageList(packages: PiPackageInfo[], targetLabel: string, byPackage: ReadonlyMap<PiPackageInfo, SettingsPluginRow[]>, pluginView: SettingsPluginPresentation): TemplateResult {
    const updateCheck = this.updateCheck;
    const checking = updateCheck?.kind === "checking";
    const updatableSources = new Set(packages.filter(canUpdatePiPackage).map(({ source }) => source));
    const availableUpdates = new Set(updateCheck?.kind === "checked" ? updateCheck.updates
      .filter(({ source, scope }) => scope === "user" && updatableSources.has(source))
      .map(({ source }) => source) : []);
    return html`
      <section class="package-section ui-settings-section" aria-label=${packagesMessages.t("configured")}>
        <div class="package-toolbar">
          <div class="ui-settings-heading">
            <h3>${packagesMessages.t("configured")}</h3>
            <p>${packagesMessages.t("configuredHelp", { target: targetLabel })}</p>
          </div>
          ${updatableSources.size === 0 ? null : html`
            <button type="button" class="secondary ui-button ui-button--action" ?disabled=${this.isOperating || this.loading || checking} @click=${() => { void this.onCheckUpdates?.(); }}>
              ${packagesMessages.t(checking ? "checkingUpdates" : "checkUpdates")}
            </button>
          `}
        </div>
        <div class="action-note update-check-status" role="status">${updateCheck?.kind === "checked"
          ? packagesMessages.t(availableUpdates.size > 0 ? "updatesFound" : "noUpdatesFound") : ""}</div>
        ${updateCheck?.kind === "failed" ? html`<div class="action-note update-check-error" role="alert" dir="auto">${packagesMessages.t("checkUpdatesFailed", { detail: updateCheck.detail })}</div>` : null}
        ${this.loading && packages.length > 0 ? html`<div class="action-note">${packagesMessages.t("refreshing", { target: targetLabel })}</div>` : null}
        ${this.renderPackageListContent(packages, targetLabel, byPackage, pluginView, availableUpdates)}
      </section>
    `;
  }

  private renderPackageListContent(packages: PiPackageInfo[], targetLabel: string, byPackage: ReadonlyMap<PiPackageInfo, SettingsPluginRow[]>, pluginView: SettingsPluginPresentation, availableUpdates: ReadonlySet<string>): TemplateResult {
    if (this.loading && packages.length === 0) return html`<div class="loading-card ui-settings-summary">${packagesMessages.t("loading", { target: targetLabel })}</div>`;
    if (packages.length === 0) return html`<div class="loading-card ui-settings-summary">${packagesMessages.t("empty", { target: targetLabel })}</div>`;
    return html`
      <div class="package-list ui-settings-list">
        ${packages.map((packageInfo) => this.renderPackage(packageInfo, byPackage.get(packageInfo), pluginView, canUpdatePiPackage(packageInfo) && availableUpdates.has(packageInfo.source)))}
      </div>
    `;
  }

  private renderPackage(packageInfo: PiPackageInfo, plugins: readonly SettingsPluginRow[] | undefined, pluginView: SettingsPluginPresentation, updateAvailable: boolean): TemplateResult {
    const updateReason = canUpdatePiPackage(packageInfo) ? undefined : packagesMessages.t("projectUpdate");
    const updating = isPiPackageOperationPending(this.operation, "update", packageInfo.source);
    const removing = isPiPackageOperationPending(this.operation, "remove", packageInfo.source);
    return html`
      <article class="package-entry">
        <div class=${`package-card ui-settings-row${packageInfo.filtered ? " filtered" : ""}`}>
          <div class="package-main">
            <strong dir="auto">${packageInfo.source}</strong>
            <small>${packagesMessages.t("metadata", { scope: packageInfo.scope, filtered: packageInfo.filtered ? "yes" : "no" })}</small>
            <details class="package-management">
              <summary aria-label=${packagesMessages.t("manageAria", { name: packageInfo.source })}>${packagesMessages.t("manage")}</summary>
              <div class="package-details">
                <small>${packagesMessages.rich("installedPath", { path: packageInfo.installedPath ?? packagesMessages.t("pathUnknown"), code })}</small>
                ${updateReason === undefined ? null : html`<small class="action-note">${updateReason}</small>`}
                <div class="package-actions ui-settings-actions">
                  ${updateAvailable || updateReason !== undefined ? null : this.renderUpdateButton(packageInfo.source, updating)}
                  <button type="button" class="danger ui-button ui-button--action" aria-label=${packagesMessages.t("removeAria", { name: packageInfo.source })} title=${packagesMessages.t("removeTitle")} ?disabled=${this.isOperating} @click=${() => { void this.removePackage(packageInfo); }}>${packagesMessages.t(removing ? "removing" : "remove")}</button>
                </div>
              </div>
            </details>
          </div>
          ${updateAvailable ? html`
            <div class="update-available">
              <span>${packagesMessages.t("updateAvailable")}</span>
              ${this.renderUpdateButton(packageInfo.source, updating)}
            </div>
          ` : null}
        </div>
        ${plugins === undefined ? null : html`
          <div class="packaged-plugins ui-settings-list" role="group" aria-label=${packagesMessages.t("packagedPlugins", { source: packageInfo.source })}>
            ${plugins.map((plugin) => pluginView.renderPlugin(plugin, true))}
          </div>
        `}
      </article>
    `;
  }

  private renderUpdateButton(source: string, updating: boolean): TemplateResult {
    return html`<button type="button" class="secondary ui-button ui-button--action" aria-label=${packagesMessages.t("updateAria", { name: source })} title=${packagesMessages.t("updateTitle")} ?disabled=${this.isOperating} @click=${() => { void this.updatePackage(source); }}>${packagesMessages.t(updating ? "updating" : "update")}</button>`;
  }

  private updateInstallSource(event: Event): void {
    this.installSource = event.target instanceof HTMLInputElement ? event.target.value : "";
    this.validationFailed = false;
  }

  private async installPackage(event: Event): Promise<void> {
    event.preventDefault();
    const validationMessage = piPackageSourceValidationMessage(this.installSource);
    if (validationMessage !== undefined) {
      this.validationFailed = true;
      return;
    }

    const source = normalizePiPackageSource(this.installSource);
    try {
      await this.onInstallPackage?.(source);
      this.installSource = "";
      this.validationFailed = false;
    } catch {
      // The parent owns network error presentation so package errors are consistent across Settings.
    }
  }

  private async removePackage(packageInfo: PiPackageInfo): Promise<void> {
    try {
      await this.onRemovePackage?.(packageInfo.source, packageInfo.scope);
    } catch {
      // The parent owns network error presentation so package errors are consistent across Settings.
    }
  }

  private async installKnownPackage(source: string): Promise<void> {
    try {
      await this.onInstallPackage?.(source);
    } catch {
      // The parent owns network error presentation so package errors are consistent across Settings.
    }
  }

  private async updatePackage(source: string): Promise<void> {
    try {
      await this.onUpdatePackage?.(source);
    } catch {
      // The parent owns network error presentation so package errors are consistent across Settings.
    }
  }

  private get packageTarget(): PiPackageTargetContext {
    return this.targetMachine ?? piPackageTargetContext(undefined);
  }

  private get isOperating(): boolean {
    return this.saving || this.operation !== undefined;
  }

  static override styles = [uiButtonStyles, uiFormStyles, uiSettingsStyles, settingsPluginStyles, css`
    :host { display: block; overflow-wrap: anywhere; }
    .package-toolbar { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: 14px; }
    .package-toolbar > div { flex: 1 1 240px; min-width: 0; }
    .package-main { flex: 1 1 240px; display: grid; gap: 6px; min-width: 0; }
    small { color: var(--pi-muted); line-height: 1.45; }
    .secondary { flex: 0 0 auto; }
    .field-error { color: var(--pi-danger); font-size: 12px; }
    .field-error:empty { display: none; }
    .install-row { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 8px; align-items: center; }
    .known-package-section, .package-section, .other-plugins { padding: 0; gap: 0; }
    .known-package-section > .ui-settings-heading, .other-plugins > .ui-settings-heading, .package-toolbar { padding: 16px; }
    .packaged-plugins { margin-inline-start: 16px; border-inline-start: 1px solid var(--pi-border-muted); }
    .loading-card, .action-note { color: var(--pi-muted); }
    .action-note { font-size: 12px; }
    .package-section > .action-note { padding: 0 16px 12px; }
    .update-check-status:empty { padding: 0; }
    .update-check-error { color: var(--pi-danger); }
    .package-management > summary { cursor: pointer; width: fit-content; max-width: 100%; padding-block: 8px; }
    .package-details { display: grid; gap: 8px; }
    .package-details > .package-actions { justify-content: flex-start; }
    .update-available { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
    .update-available > span { color: var(--pi-text); font-size: 12px; }
    .package-card, .known-package-card { align-items: center; }
    .package-card.filtered { opacity: .82; }
    .package-main strong, .package-main small { overflow-wrap: anywhere; }
    code { color: var(--pi-text); font: 12px var(--pi-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace); overflow-wrap: anywhere; }

    @media (max-width: 760px) {
      .install-row { grid-template-columns: minmax(0, 1fr); }
      .install-row > .ui-button { justify-self: start; }
      .package-main { flex-basis: 100%; }
    }
  `];
}

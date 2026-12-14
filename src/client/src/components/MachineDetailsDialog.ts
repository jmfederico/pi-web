import { LitElement, html } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { configApi, type Machine, type PiWebConfigResponse } from "../api";
import { LocalizationController } from "../localization/browser";
import { machineMessages as messages } from "../machineMessages";
import { stylesheetIntegrationCapability } from "../plugins/styles";
import "./ModalSurface";
import { renderSettingsConfigFile, settingsConfigDetailsMessages } from "./settings/settingsConfigDetails";
import { enforcedSetting, settingControls, type SettingsConfigUpdate } from "./settings/settingsConfigUpdate";
import { uiDialogStyles, uiFormStyles } from "./ui/dialogStyles";
import { uiSettingsStyles } from "./ui/settingsStyles";

const namePath = "/installationName";

@customElement("machine-details-dialog")
export class MachineDetailsDialog extends LitElement {
  static override styles = [uiDialogStyles, uiFormStyles, uiSettingsStyles];

  constructor() {
    super();
    stylesheetIntegrationCapability.createController(this);
    new LocalizationController(this);
  }

  @property({ attribute: false }) machine?: Machine;
  @property({ attribute: false }) onClose?: () => void;
  @property({ attribute: false }) onSaved?: (machineId: string) => void;

  @state() private config?: PiWebConfigResponse;
  @state() private draft = "";
  @state() private loading = true;
  @state() private saving = false;
  @state() private error: string | undefined;

  protected override firstUpdated(): void {
    void this.loadConfig();
  }

  private async loadConfig(): Promise<void> {
    if (this.machine === undefined) return;
    this.loading = true;
    this.error = undefined;
    try {
      this.config = await configApi.config(this.machine.id);
      this.draft = this.config.effectiveConfig.installationName ?? "";
    } catch (error) {
      this.error = String(error);
    } finally {
      this.loading = false;
    }
  }

  private get canSave(): boolean {
    return this.config !== undefined && !this.saving && enforcedSetting(this.config, namePath) === undefined
      && this.draft.trim() !== (this.config.effectiveConfig.installationName ?? "");
  }

  private async save(update: SettingsConfigUpdate): Promise<void> {
    const machine = this.machine;
    if (machine === undefined || this.saving || this.config === undefined || enforcedSetting(this.config, namePath) !== undefined) return;
    this.saving = true;
    this.error = undefined;
    try {
      await configApi.updateConfig(update, machine.id);
    } catch (error) {
      this.error = String(error);
      return;
    } finally {
      this.saving = false;
    }
    this.onSaved?.(machine.id);
    this.onClose?.();
  }

  override render() {
    const machine = this.machine;
    if (machine === undefined) return null;
    const title = messages.t("detailsFor", { name: machine.name });
    const config = this.config;
    return html`
      <modal-surface .label=${title} .busy=${this.saving} .onClose=${this.onClose} .initialFocus=${".ui-dialog-title"}>
        <form class="ui-form" @submit=${(event: SubmitEvent) => {
          event.preventDefault();
          if (this.canSave) void this.save({ set: { installationName: this.draft.trim() } });
        }}>
          <header class="ui-dialog-header">
            <strong class="ui-dialog-title" tabindex="-1"><bdi>${title}</bdi></strong>
            <button type="button" class="ui-button ui-button--icon" aria-label=${messages.t("closeDetails")} ?disabled=${this.saving} @click=${this.onClose}>×</button>
          </header>
          <div class="ui-dialog-body ui-form-body">
            ${machine.baseUrl === undefined && machine.nameOverride === undefined ? null : html`<dl class="ui-settings-details">
              ${machine.baseUrl === undefined ? null : html`<div><dt>${messages.t("urlLabel")}</dt><dd class="ui-settings-detail-value--path"><bdi dir="ltr">${machine.baseUrl}</bdi></dd></div>`}
              ${machine.nameOverride === undefined ? null : html`<div><dt>${messages.t("displayName")}</dt><dd><bdi>${machine.nameOverride}</bdi></dd></div>`}
            </dl>`}
            ${this.loading ? html`<p role="status">${messages.t("loadingDetails")}</p>` : null}
            ${this.error === undefined ? null : html`<p class="ui-form-error" role="alert">${this.error}</p>`}
            ${config === undefined ? (this.loading ? null : html`<button type="button" class="ui-button" @click=${() => { void this.loadConfig(); }}>${messages.t("retryDetails")}</button>`) : html`
              <div class="ui-form-field">
                <label for="installation-name">${messages.t("installationName")}</label>
                <input id="installation-name" class="ui-input" maxlength="120" dir="auto" autocomplete="off" placeholder="PI-WEB"
                  aria-describedby="installation-name-help" .value=${this.draft}
                  ?disabled=${this.saving || enforcedSetting(config, namePath) !== undefined}
                  @input=${(event: Event) => { if (event.target instanceof HTMLInputElement) this.draft = event.target.value; }}>
                <small id="installation-name-help">${messages.t("installationNameHelp")}</small>
                ${settingControls(config, namePath, this.saving, (paths) => this.save({ unset: paths }))}
              </div>
              <section class="ui-settings-detail-section">
                <h3>${settingsConfigDetailsMessages.t("heading")}</h3>
                <dl class="ui-settings-details">${renderSettingsConfigFile(config)}</dl>
              </section>
            `}
          </div>
          <footer class="ui-dialog-footer">
            <button type="button" class="ui-button" ?disabled=${this.saving} @click=${this.onClose}>${messages.t("cancel")}</button>
            <button type="submit" class="ui-button ui-button--primary" ?disabled=${!this.canSave}>${messages.t(this.saving ? "saving" : "save")}</button>
          </footer>
        </form>
      </modal-surface>
    `;
  }
}

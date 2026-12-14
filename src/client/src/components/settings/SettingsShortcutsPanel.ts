import { localization, LocalizationController } from "../../localization/browser";
import { shortcutMessages as messages } from "./settingsAppearanceMessages";
import { repeat } from "lit/directives/repeat.js";
import { stylesheetIntegrationCapability } from "../../plugins/styles";
import { css, html, LitElement, nothing, type PropertyValues, type TemplateResult } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { live } from "lit/directives/live.js";
import type { AppAction } from "../../actions";
import type { PiWebConfigResponse, PiWebConfigValues, PiWebShortcutConfig } from "../../api";
import { formatShortcut, parseShortcutInput, resolveShortcutBindings, shortcutPreferenceForAction, shortcutSequenceTimeoutMs, shortcutTokenFromEvent, type ShortcutBindingResolution, type ShortcutParseIssue } from "../../keyboardShortcuts";
import { defaultLeader, hintPreferences, leaderPreference, parseLeader, previewLeaderChange, shortcutLeader, withShortcutLeader } from "../../shortcutLeader";
import { composerShortcutActions, isComposerShortcut } from "../../composerShortcuts";
import { uiButtonStyles } from "../ui/controlStyles";
import { uiFormStyles } from "../ui/formStyles";
import { uiSettingsStyles } from "../ui/settingsStyles";
import "./SettingsPanelFrame";
import { enforcedSetting, settingControls, type ResetSettings } from "./settingsConfigUpdate";
import { renderSettingsConfigFile, settingsConfigDetailsMessages } from "./settingsConfigDetails";
import type { SettingsNotice } from "./SettingsPanelFrame";

const RECORD_SHORTCUT_LISTENER_OPTIONS = { capture: true } as const;

function renderShortcutsDescription(): TemplateResult {
  return html`${messages.rich("description", { code: (parts) => html`<code dir="ltr">${parts}</code>` })}`;
}

@customElement("settings-shortcuts-panel")
export class SettingsShortcutsPanel extends LitElement {
  constructor() {
    super();
    new LocalizationController(this, localization, () => {
      this.localizationPending = true;
    });
    stylesheetIntegrationCapability.createController(this);
  }

  @property({ attribute: false }) actions: AppAction[] = [];
  @property({ attribute: false }) configResponse: PiWebConfigResponse | undefined;
  @property({ type: Boolean }) loading = false;
  @property({ type: Boolean }) saving = false;
  @property() error = "";
  @property() savedMessage = "";
  @property({ attribute: false }) scope: string | TemplateResult = "";
  @property({ attribute: false }) onReload?: () => void | Promise<void>;
  @property({ attribute: false }) onReset?: ResetSettings;
  @property({ attribute: false }) onSave?: (config: PiWebConfigValues) => void | Promise<void>;
  @state() private drafts: Record<string, string> = {};
  @state() private localError: { kind: "parse"; input: string } | { kind: "invalidKey" | "singleChord" } | { kind: "save"; diagnostic: string } | undefined;
  @state() private recording: RecordingState | undefined;
  private pendingSaves = new Map<string, { action: Pick<AppAction, "id" | "shortcutAliases">; preference: string | null | undefined; draft: string | undefined }>();
  private localizationPending = false;
  private focusAfterLocalization: HTMLElement | undefined;
  private recordingTimer: number | undefined;
  private recordingListenerActive = false;

  private readonly onRecordKeyDown = (event: KeyboardEvent): void => {
    const recording = this.recording;
    if (recording === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.repeat) return;

    if (event.key === "Escape") {
      this.stopRecording();
      return;
    }

    const token = shortcutTokenFromEvent(event);
    if (token === undefined) {
      this.localError = { kind: "invalidKey" };
      return;
    }
    const tokens = [...recording.tokens, token];
    this.localError = undefined;
    this.drafts = { ...this.drafts, [recording.actionId]: tokens.join(" ") };
    this.recording = { actionId: recording.actionId, tokens };
    if (isComposerShortcut(recording.actionId) || recording.actionId === leaderPreference) this.stopRecording();
    else this.armRecordingTimer();
  };

  protected override willUpdate(changed: PropertyValues<this>): void {
    if (this.localizationPending) {
      this.localizationPending = false;
      const root = this.getRootNode();
      const focused = "activeElement" in root && root.activeElement === this
        ? this.shadowRoot?.activeElement : null;
      if (focused instanceof HTMLElement) this.focusAfterLocalization = focused;
    }
    if (this.configResponse === undefined || this.loading || this.saving || enforcedSetting(this.configResponse, "/shortcuts") !== undefined) this.stopRecording();
    if (changed.has("configResponse") && this.configResponse !== undefined) {
      for (const [actionId, pending] of this.pendingSaves) {
        if (shortcutPreferenceForAction(pending.action, this.configResponse.config.shortcuts) !== pending.preference) continue;
        if (this.drafts[actionId] === pending.draft) {
          this.drafts = Object.fromEntries(Object.entries(this.drafts).filter(([id]) => id !== actionId));
        }
        this.pendingSaves.delete(actionId);
      }
    }
  }

  protected override updated(): void {
    const focused = this.focusAfterLocalization;
    this.focusAfterLocalization = undefined;
    // Moving keyed groups into translated sort order can blur a retained field.
    // Capture in willUpdate, not on notification, so pending updates cannot steal focus.
    if (focused?.isConnected === true && this.shadowRoot?.activeElement === null) {
      focused.focus({ preventScroll: true });
    }
  }

  override disconnectedCallback(): void {
    this.focusAfterLocalization = undefined;
    this.stopRecording();
    super.disconnectedCallback();
  }

  override render(): TemplateResult {
    const defaults = withShortcutLeader(this.actions, this.configResponse?.effectiveConfig.shortcuts);
    const groups = shortcutGroups([...composerShortcutActions(undefined, (mobile) => ({
      title: messages.t("composerTitle", { screen: mobile ? "mobile" : "desktop" }),
      description: messages.t("composerDescription"),
    })), ...defaults]);
    const shortcutResolutions = this.shortcutResolutions(defaults);
    return html`
      <settings-panel-frame
        heading=${messages.t("heading")}
        .scope=${this.scope}
        .description=${renderShortcutsDescription()}
        actionLabel=${messages.t("refresh")}
        .actionDisabled=${this.loading || this.saving}
        .notices=${this.panelNotices()}
        .onAction=${this.onReload}
      >
        ${this.configResponse === undefined && this.loading ? html`<div class="loading-card ui-settings-section" role="status">${messages.t("loading")}</div>` : html`
          ${this.configResponse === undefined ? html`<div class="loading-card ui-settings-section" role="status">${messages.t("unavailable")}</div>` : null}
          <section class="shortcut-group ui-settings-section">
            <div class="ui-settings-heading"><h3>${messages.t("sendBehavior")}</h3></div>
            <div class="ui-form-field">
              <label class="shortcut-input-label ui-form-field">
                <span>${messages.t("sendWhileRunning")}</span>
                <select class="ui-input" aria-describedby="send-behavior-help" .value=${live(this.configResponse?.effectiveConfig.defaultStreamingBehavior ?? "steer")} ?disabled=${this.loading || this.saving || this.configResponse === undefined || enforcedSetting(this.configResponse, "/defaultStreamingBehavior") !== undefined} @change=${(event: Event) => { void this.saveSendBehavior(event); }}>
                  <option value="steer">${messages.t("steer")}</option>
                  <option value="followUp">${messages.t("followUp")}</option>
                </select>
              </label>
              <small id="send-behavior-help" class="ui-settings-field-note">${messages.t("sendHelp")}</small>
              ${settingControls(this.configResponse, "/defaultStreamingBehavior", this.loading || this.saving, this.onReset)}
            </div>
          </section>
          ${this.renderLeader()}
          <section class="shortcut-group ui-settings-section">
            <div class="ui-settings-heading"><h3>${messages.t("hintHeading")}</h3></div>
            ${(["contextualHints", "shortcutPanel"] as const).map((name) => {
              const id = hintPreferences[name];
              const shown = this.configResponse?.effectiveConfig.shortcuts?.[id] !== null;
              return html`<label class="ui-checkbox-field">
                <input type="checkbox" .checked=${live(shown)}
                  ?disabled=${this.loading || this.saving || this.configResponse === undefined || enforcedSetting(this.configResponse, "/shortcuts") !== undefined}
                  @change=${() => { void this.saveShortcutPreference({ id }, shown ? null : undefined); }}>
                <span>${messages.t(name)}</span>
              </label>`;
            })}
          </section>
          ${groups.length === 0 ? html`<div class="loading-card ui-settings-section">${messages.t("noActions")}</div>` : repeat(groups, (group) => group.id, (group) => html`
            <section class="shortcut-group ui-settings-section">
              <div class="ui-settings-heading"><h3>${group.name}</h3></div>
              <div class="shortcut-list ui-settings-list">
                ${repeat(group.actions, (action) => action.id, (action) => this.renderShortcutRow(action, shortcutResolutions.get(action.id)))}
              </div>
            </section>
          `)}
          ${this.renderConfigDetails()}
        `}
      </settings-panel-frame>
    `;
  }

  private renderConfigDetails(): TemplateResult {
    const config = this.configResponse;
    return html`
      <section class="ui-settings-section">
        <div class="ui-settings-heading"><h3>${settingsConfigDetailsMessages.t("heading")}</h3></div>
        ${config === undefined ? null : html`<dl class="ui-settings-details">${renderSettingsConfigFile(config)}</dl>`}
        <div class="ui-form-field">
          <small class="ui-settings-field-note">${messages.rich("configHelp", { code: (parts) => html`<code dir="ltr">${parts}</code>` })}</small>
          ${settingControls(config, "/shortcuts", this.loading || this.saving, this.onReset)}
        </div>
        <details>
          <summary>${messages.t("details")}</summary>
          <div class="shortcut-details ui-form-field">
            <p>${messages.t("editableHelp")}</p>
            <p>${messages.t("screenHelp")}</p>
            <p>${messages.t("priorityHelp")}</p>
          </div>
        </details>
      </section>
    `;
  }

  private async saveSendBehavior(event: Event): Promise<void> {
    const value = event.target instanceof HTMLSelectElement ? event.target.value : undefined;
    if (this.configResponse === undefined || (value !== "steer" && value !== "followUp")) return;
    await this.onSave?.({ defaultStreamingBehavior: value });
  }

  private panelNotices(): readonly SettingsNotice[] {
    const notices: SettingsNotice[] = [];
    const local = this.localError;
    const parsed = local?.kind === "parse" ? parseShortcutInput(local.input, presentParseIssue) : undefined;
    const error = local === undefined ? this.error : local.kind === "parse"
      ? parsed?.ok === false ? parsed.message : ""
      : local.kind === "save" ? messages.t("saveFailure", { diagnostic: local.diagnostic }) : messages.t(local.kind);
    if (error !== "") notices.push({ type: "error", content: error });
    if (this.savedMessage !== "") notices.push({ type: "success", content: this.savedMessage });
    return notices;
  }

  private renderLeader(): TemplateResult {
    const shortcuts = this.configResponse?.effectiveConfig.shortcuts ?? {};
    const current = shortcutLeader(shortcuts);
    const locked = enforcedSetting(this.configResponse, "/shortcuts") !== undefined;
    const disabled = locked || this.loading || this.saving || this.configResponse === undefined;
    const input = locked ? current : this.drafts[leaderPreference] ?? current;
    const next = parseLeader(input);
    const preview = next === undefined || next === current ? undefined : previewLeaderChange(this.actions, shortcuts, next);
    const recording = this.recording?.actionId === leaderPreference;
    const title = messages.t("leader");
    return html`
      <section class="shortcut-group ui-settings-section">
        <label class="ui-form-field">
          <span>${title}</span>
          <input class="shortcut-input ui-input" dir="ltr" data-action-id=${leaderPreference} .value=${input}
            aria-describedby="leader-help leader-preview" aria-invalid=${next === undefined ? "true" : "false"}
            autocomplete="off" autocapitalize="off" spellcheck="false" ?disabled=${disabled}
            @keydown=${(event: KeyboardEvent) => { if (event.repeat && event.key.length === 1 && !event.isComposing) event.preventDefault(); }}
            @input=${(event: Event) => { this.updateDraft(leaderPreference, inputValue(event)); }}>
        </label>
        <p id="leader-help">${messages.t("leaderHelp", { key: formatShortcut(current) })}</p>
        <div id="leader-preview" role="status">
          ${recording ? this.recordingHint(leaderPreference) : next === undefined ? messages.t("leaderInvalid") : nothing}
          ${preview === undefined ? nothing : html`
            <strong>${messages.t("leaderPreview", { count: preview.changes.length })}</strong>
            ${preview.changes.map((change) => {
              const binding = preview.resolutions.find((item) => item.action.id === change.id);
              const conflict = shortcutConflictLabel(binding);
              return html`<div class="leader-change">
                <bdi>${change.title}</bdi>
                <span dir="ltr"><kbd>${formatShortcut(change.before)}</kbd> → <kbd>${formatShortcut(change.after)}</kbd></span>
                ${conflict === undefined ? nothing : html`<small class=${shortcutConflictClass(binding)}>${conflict}</small>`}
              </div>`;
            })}
          `}
        </div>
        <div class="ui-settings-actions">
          <button class="ui-button ui-button--action ui-button--primary" ?disabled=${disabled || preview === undefined}
            @click=${() => { if (preview !== undefined) void this.savePreferences({ id: leaderPreference }, preview.shortcuts); }}>${messages.t("applyLeader")}</button>
          <button class="ui-button ui-button--action" ?disabled=${disabled} aria-label=${messages.t("recordFor", { title, recording: recording ? "yes" : "no" })}
            @click=${() => { void this.toggleRecording(leaderPreference); }}>${messages.t(recording ? "cancelRecording" : "record")}</button>
          <button class="ui-button ui-button--action" ?disabled=${disabled || input === defaultLeader}
            @click=${() => { this.stopRecording(); this.updateDraft(leaderPreference, defaultLeader); }}>${messages.t("resetLeader", { key: formatShortcut(defaultLeader) })}</button>
        </div>
      </section>`;
  }

  private renderShortcutRow(action: AppAction, resolution: ShortcutBindingResolution | undefined): TemplateResult {
    const shortcuts = this.configResponse?.effectiveConfig.shortcuts;
    const configured = shortcutPreferenceForAction(action, shortcuts);
    const state = shortcutState(action, shortcuts);
    const inputText = this.shortcutInputText(action);
    const parsedInput = inputText.trim() === "" ? undefined : parseShortcutInput(inputText);
    const previewShortcut = parsedInput?.ok === true ? parsedInput.shortcut : effectiveShortcut(action, shortcuts);
    const hasConfiguredShortcut = configured !== undefined;
    const hasDraft = this.drafts[action.id] !== undefined;
    const displayState = hasDraft && inputText.trim() !== "" ? "custom" : state;
    const recordingHint = this.recordingHint(action.id);
    const conflictLabel = shortcutConflictLabel(resolution);
    const controlsDisabled = this.loading || this.saving || this.configResponse === undefined || enforcedSetting(this.configResponse, "/shortcuts") !== undefined;
    return html`
      <article class=${`ui-settings-row ${shortcutRowClass(resolution)}`}>
        <div class="shortcut-main">
          <strong dir="auto">${action.title}</strong>
          ${action.description !== undefined && action.description !== "" ? html`<small dir="auto">${action.description}</small>` : null}
          <small class="shortcut-id" dir="ltr">${action.id}</small>
          <small>${action.shortcut !== undefined && action.shortcut !== "" ? messages.rich("defaultShortcut", { shortcut: formatShortcut(action.shortcut), key: (parts) => html`<kbd dir="ltr">${parts}</kbd>` }) : messages.t("noDefaultShortcut")}</small>
        </div>
        <div class="shortcut-editor">
          <div class="shortcut-status">
            ${previewShortcut !== undefined && previewShortcut !== "" ? html`<kbd dir="ltr">${formatShortcut(previewShortcut)}</kbd>` : html`<span class="unassigned">${messages.t(state === "disabled" ? "disabled" : "unassigned")}</span>`}
            <small class=${displayState}>${messages.t("state", { state: displayState, unsaved: hasDraft ? "yes" : "no" })}</small>
            ${conflictLabel === undefined ? null : html`<small class=${shortcutConflictClass(resolution)}>${conflictLabel}</small>`}
          </div>
          <label class="shortcut-input-label ui-form-field">
            <span>${messages.t("shortcut")}</span>
            <input
              class="shortcut-input ui-input"
              dir="ltr"
              data-action-id=${action.id}
              aria-label=${messages.t("shortcutFor", { title: action.title })}
              aria-describedby=${recordingHint !== "" ? `recording-${action.id}` : nothing}
              .value=${inputText}
              placeholder=${action.shortcut ?? "w s"}
              autocomplete="off"
              autocapitalize="off"
              spellcheck="false"
              ?disabled=${controlsDisabled}
              @input=${(event: Event) => { this.updateDraft(action.id, inputValue(event)); }}
            >
          </label>
          ${recordingHint !== "" ? html`<small class="recording-hint" id=${`recording-${action.id}`} role="status">${recordingHint}</small>` : null}
          <div class="shortcut-actions ui-settings-actions">
            <button class="primary ui-button ui-button--action ui-button--primary" aria-label=${messages.t("saveFor", { title: action.title })} ?disabled=${controlsDisabled || !hasDraft || inputText.trim() === ""} @click=${() => { void this.saveShortcut(action); }}>${messages.t("save")}</button>
            <button class="ui-button ui-button--action" aria-label=${messages.t("recordFor", { title: action.title, recording: this.recording?.actionId === action.id ? "yes" : "no" })} ?disabled=${controlsDisabled} @click=${() => { void this.toggleRecording(action.id); }}>${messages.t(this.recording?.actionId === action.id ? "cancelRecording" : "record")}</button>
            <button class="ui-button ui-button--action" aria-label=${messages.t("disableFor", { title: action.title })} ?disabled=${controlsDisabled || configured === null} @click=${() => { void this.setShortcutNone(action); }}>${messages.t("disable")}</button>
            <button class="ui-button ui-button--action" aria-label=${messages.t("restoreFor", { title: action.title })} ?disabled=${controlsDisabled || !hasConfiguredShortcut} @click=${() => { void this.resetShortcut(action); }}>${messages.t("restore")}</button>
          </div>
        </div>
      </article>
    `;
  }

  private shortcutInputText(action: AppAction): string {
    const draft = this.drafts[action.id];
    if (draft !== undefined && enforcedSetting(this.configResponse, "/shortcuts") === undefined) return draft;
    const configured = shortcutPreferenceForAction(action, this.configResponse?.effectiveConfig.shortcuts);
    if (configured === null) return "";
    return configured ?? action.shortcut ?? "";
  }

  private recordingHint(actionId: string): string {
    const recording = this.recording;
    if (recording?.actionId !== actionId) return "";
    if (recording.tokens.length === 0) return messages.t("recording");
    return messages.t("recordingSequence", { shortcut: formatShortcut(recording.tokens.join(" ")) });
  }

  private updateDraft(actionId: string, value: string): void {
    this.drafts = { ...this.drafts, [actionId]: value };
    this.localError = undefined;
  }

  private async saveShortcut(action: AppAction): Promise<void> {
    this.stopRecording();
    const input = this.shortcutInputText(action).trim();
    const parsed = parseShortcutInput(input);
    if (!parsed.ok) {
      this.localError = { kind: "parse", input };
      return;
    }
    if (isComposerShortcut(action.id) && parsed.tokens.length !== 1) {
      this.localError = { kind: "singleChord" };
      return;
    }
    this.localError = undefined;
    await this.saveShortcutPreference(action, parsed.shortcut);
  }

  private async setShortcutNone(action: AppAction): Promise<void> {
    this.stopRecording();
    this.localError = undefined;
    await this.saveShortcutPreference(action, null);
  }

  private async resetShortcut(action: AppAction): Promise<void> {
    this.stopRecording();
    this.localError = undefined;
    await this.saveShortcutPreference(action, undefined);
  }

  private async saveShortcutPreference(action: Pick<AppAction, "id" | "shortcutAliases">, shortcut: string | null | undefined): Promise<void> {
    if (this.configResponse === undefined || this.onSave === undefined || enforcedSetting(this.configResponse, "/shortcuts") !== undefined) return;
    const currentShortcuts = this.configResponse.effectiveConfig.shortcuts ?? {};
    const migratedShortcuts = withoutShortcutPreferences(currentShortcuts, [action.id, ...(action.shortcutAliases ?? [])]);
    const shortcuts = shortcut === undefined ? migratedShortcuts : { ...migratedShortcuts, [action.id]: shortcut };
    await this.savePreferences(action, shortcuts);
  }

  private async savePreferences(action: Pick<AppAction, "id" | "shortcutAliases">, shortcuts: PiWebShortcutConfig): Promise<void> {
    if (this.configResponse === undefined || this.onSave === undefined || enforcedSetting(this.configResponse, "/shortcuts") !== undefined) return;
    this.stopRecording();
    this.localError = undefined;
    const pending = { action, preference: shortcuts[action.id], draft: this.drafts[action.id] };
    this.pendingSaves.set(action.id, pending);
    try {
      // A resolved callback is not acknowledgement: the owner may catch save errors.
      // Clear the draft only when the returned config contains this preference.
      await this.onSave({ shortcuts });
      this.requestUpdate();
    } catch (error) {
      if (this.pendingSaves.get(action.id) === pending) this.pendingSaves.delete(action.id);
      this.localError = { kind: "save", diagnostic: error instanceof Error ? error.message : String(error) };
    }
  }

  private shortcutResolutions(defaults: AppAction[]): Map<string, ShortcutBindingResolution> {
    const shortcuts = this.previewShortcutConfig();
    // Desktop/mobile composer bindings are mutually exclusive and do not disable app bindings.
    const resolutions = [
      ...resolveShortcutBindings(defaults, shortcuts, { enabledOnly: true }),
      ...composerShortcutActions().flatMap((action) => resolveShortcutBindings([action], shortcuts)),
    ];
    return new Map(resolutions.map((resolution) => [resolution.action.id, resolution]));
  }

  private previewShortcutConfig(): PiWebShortcutConfig | undefined {
    const shortcuts = { ...(this.configResponse?.effectiveConfig.shortcuts ?? {}) };
    for (const [actionId, draft] of Object.entries(enforcedSetting(this.configResponse, "/shortcuts") !== undefined ? {} : this.drafts)) {
      if (actionId === leaderPreference) continue;
      const trimmedDraft = draft.trim();
      if (trimmedDraft === "") continue;
      const parsed = parseShortcutInput(trimmedDraft);
      if (parsed.ok) shortcuts[actionId] = parsed.shortcut;
    }
    return Object.keys(shortcuts).length === 0 ? undefined : shortcuts;
  }

  private async toggleRecording(actionId: string): Promise<void> {
    if (this.recording?.actionId === actionId) {
      this.stopRecording();
      return;
    }
    this.stopRecording();
    this.localError = undefined;
    this.recording = { actionId, tokens: [] };
    this.ensureRecordingListener();
    await this.updateComplete;
    this.focusShortcutInput(actionId);
  }

  private focusShortcutInput(actionId: string): void {
    for (const input of this.renderRoot.querySelectorAll<HTMLInputElement>(".shortcut-input")) {
      if (input.dataset["actionId"] === actionId) {
        input.focus();
        input.select();
        return;
      }
    }
  }

  private armRecordingTimer(): void {
    this.clearRecordingTimer();
    this.recordingTimer = window.setTimeout(() => {
      this.recordingTimer = undefined;
      this.stopRecording();
    }, shortcutSequenceTimeoutMs);
  }

  private stopRecording(): void {
    this.clearRecordingTimer();
    this.removeRecordingListener();
    this.recording = undefined;
  }

  private clearRecordingTimer(): void {
    if (this.recordingTimer === undefined) return;
    window.clearTimeout(this.recordingTimer);
    this.recordingTimer = undefined;
  }

  private ensureRecordingListener(): void {
    if (this.recordingListenerActive) return;
    window.addEventListener("keydown", this.onRecordKeyDown, RECORD_SHORTCUT_LISTENER_OPTIONS);
    this.recordingListenerActive = true;
  }

  private removeRecordingListener(): void {
    if (!this.recordingListenerActive) return;
    window.removeEventListener("keydown", this.onRecordKeyDown, RECORD_SHORTCUT_LISTENER_OPTIONS);
    this.recordingListenerActive = false;
  }

  static override styles = [uiButtonStyles, uiFormStyles, uiSettingsStyles, css`
    :host { display: block; }
    h3, p { margin: 0; }
    p { color: var(--pi-muted); line-height: 1.45; }
    summary { cursor: pointer; }
    .shortcut-details { margin-block-start: 8px; }
    code { border: 1px solid var(--pi-border-muted); border-radius: 5px; background: var(--pi-bg); padding: 1px 4px; color: var(--pi-text); font: 12px var(--pi-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace); overflow-wrap: anywhere; }
    .shortcut-group { margin: 0; }
    .shortcut-group:has(.shortcut-list) { padding: 0; gap: 0; }
    .shortcut-group:has(.shortcut-list) > .ui-settings-heading { padding: 16px; background: var(--pi-surface); }
    .shortcut-row { display: grid; grid-template-columns: minmax(0, 1fr) minmax(360px, 48%); align-items: start; }
    .shortcut-row.shadowed { background: color-mix(in srgb, var(--pi-warning) 5%, var(--pi-surface)); }
    .shortcut-row.shadowing { background: color-mix(in srgb, var(--pi-accent) 5%, var(--pi-surface)); }
    .shortcut-row:last-child { border-bottom: 0; }
    .shortcut-main { min-width: 0; display: grid; gap: 4px; }
    .shortcut-main strong, .shortcut-main small { overflow-wrap: anywhere; }
    .shortcut-main small { color: var(--pi-muted); }
    .shortcut-id { font-family: var(--pi-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace); }
    .shortcut-editor { min-width: 0; display: grid; gap: 8px; }
    .shortcut-status { display: flex; align-items: center; justify-content: flex-end; gap: 8px; flex-wrap: wrap; }
    .shortcut-status small { color: var(--pi-muted); font-size: 11px; }
    .shortcut-status small.custom { color: var(--pi-accent); }
    .shortcut-status small.disabled { color: var(--pi-warning); }
    .leader-change { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding-block: 6px; overflow-wrap: anywhere; }
    .leader-change kbd { white-space: normal; }
    .leader-change .conflict, .shortcut-status small.conflict.shadowing { color: var(--pi-accent); }
    .shortcut-status small.conflict.shadowed { color: var(--pi-warning); }
    .shortcut-input { --ui-input-font-family: var(--pi-control-monospace-font-family, var(--pi-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace)); }
    kbd { border: 1px solid var(--pi-border); border-radius: 6px; background: var(--pi-bg); color: var(--pi-text-secondary); padding: 3px 7px; font: 12px var(--pi-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace); white-space: nowrap; }
    .unassigned { color: var(--pi-muted); font-size: 12px; }
    .recording-hint { color: var(--pi-accent); font-size: 12px; }

    @media (max-width: 760px) {
      .shortcut-row { grid-template-columns: minmax(0, 1fr); align-items: start; }
      .shortcut-status, .shortcut-actions { justify-content: flex-start; }
    }
  `];
}

interface RecordingState {
  actionId: string;
  tokens: string[];
}

type ShortcutState = "default" | "custom" | "disabled" | "unassigned";

function shortcutRowClass(resolution: ShortcutBindingResolution | undefined): string {
  if (resolution?.active === false) return "shortcut-row shadowed";
  if (resolution?.active === true && resolution.shadows.length > 0) return "shortcut-row shadowing";
  return "shortcut-row";
}

function shortcutConflictClass(resolution: ShortcutBindingResolution | undefined): string {
  return resolution?.active === false ? "conflict shadowed" : "conflict shadowing";
}

function shortcutConflictLabel(resolution: ShortcutBindingResolution | undefined): string | undefined {
  if (resolution === undefined) return undefined;
  if (!resolution.active) return messages.t("inactive", { title: resolution.shadowedBy?.action.title ?? messages.t("anotherAction") });
  const count = resolution.shadows.length;
  if (count === 0) return undefined;
  return messages.t("conflict", {
    count,
    names: localization.list(resolution.shadows.slice(0, 2).map((binding) => binding.action.title)),
    more: Math.max(0, count - 2),
  });
}

function shortcutGroups(actions: AppAction[]): { id: string; name: string; actions: AppAction[] }[] {
  const grouped = new Map<string, { id: string; name: string; actions: AppAction[] }>();
  for (const action of actions) {
    const composer = isComposerShortcut(action.id);
    const id = composer ? "composer" : JSON.stringify([action.group ?? null]);
    const group = grouped.get(id) ?? {
      id,
      name: composer ? messages.t("composerGroup") : action.group ?? messages.t("otherGroup"),
      actions: [],
    };
    group.actions.push(action);
    grouped.set(id, group);
  }
  // Stable keys keep focused fields and recording state attached to action identity
  // when translated titles change the visible sort order.
  return [...grouped.values()].sort((a, b) => a.name.localeCompare(b.name, localization.language)).map((group) => ({
    ...group, actions: group.actions.sort((a, b) => a.title.localeCompare(b.title, localization.language)),
  }));
}

function withoutShortcutPreferences(shortcuts: PiWebShortcutConfig, actionIds: readonly string[]): PiWebShortcutConfig {
  const removed = new Set(actionIds);
  return Object.fromEntries(Object.entries(shortcuts).filter(([shortcutActionId]) => !removed.has(shortcutActionId)));
}

function effectiveShortcut(action: AppAction, shortcuts: PiWebShortcutConfig | undefined): string | undefined {
  const configured = shortcutPreferenceForAction(action, shortcuts);
  if (configured === null) return undefined;
  return configured ?? action.shortcut;
}

function shortcutState(action: AppAction, shortcuts: PiWebShortcutConfig | undefined): ShortcutState {
  const configured = shortcutPreferenceForAction(action, shortcuts);
  if (configured === null) return "disabled";
  if (configured !== undefined) return "custom";
  return action.shortcut === undefined || action.shortcut === "" ? "unassigned" : "default";
}

function presentParseIssue(issue: ShortcutParseIssue): string {
  return "value" in issue ? messages.t(issue.kind, { value: issue.value }) : messages.t(issue.kind);
}

function inputValue(event: Event): string {
  return event.target instanceof HTMLInputElement ? event.target.value : "";
}

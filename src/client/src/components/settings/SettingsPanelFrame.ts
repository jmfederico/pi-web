import { LocalizationController } from "../../localization/browser";
import { frameMessages as messages } from "./settingsAppearanceMessages";
import { stylesheetIntegrationCapability } from "../../plugins/styles";
import { css, html, LitElement, nothing, type TemplateResult } from "lit";
import { customElement, property } from "lit/decorators.js";

import { uiButtonStyles } from "../ui/controlStyles";
import { uiNoticeStyles } from "../ui/noticeStyles";

export const SETTINGS_NOTICE_TONES = ["error", "success", "warning", "info"] as const;
export type SettingsNoticeTone = (typeof SETTINGS_NOTICE_TONES)[number];

export const SETTINGS_NOTICE_TYPES = ["availability", "error", "success", "security", "warning", "info"] as const;
export type SettingsNoticeType = (typeof SETTINGS_NOTICE_TYPES)[number];

export type SettingsNoticeRole = "alert" | "note" | "status";
export type SettingsNoticeContent = string | TemplateResult;

export interface SettingsNotice {
  readonly type: SettingsNoticeType;
  readonly content: SettingsNoticeContent;
  readonly tone?: SettingsNoticeTone;
  readonly title?: string;
  readonly role?: SettingsNoticeRole;
}

const DEFAULT_NOTICE_TONE: Record<SettingsNoticeType, SettingsNoticeTone> = {
  availability: "error",
  error: "error",
  success: "success",
  security: "warning",
  warning: "warning",
  info: "info",
};

export function settingsNoticeTone(notice: SettingsNotice): SettingsNoticeTone {
  return notice.tone ?? DEFAULT_NOTICE_TONE[notice.type];
}

@customElement("settings-panel-frame")
export class SettingsPanelFrame extends LitElement {
  constructor() {
    super();
    new LocalizationController(this);
    stylesheetIntegrationCapability.createController(this);
  }

  @property() heading = "";
  @property({ attribute: false }) scope: SettingsNoticeContent = "";
  @property({ attribute: false }) description: SettingsNoticeContent = "";
  @property() actionLabel = "";
  @property() actionTitle = "";
  @property({ type: Boolean }) actionDisabled = false;
  @property({ attribute: false }) notices: readonly SettingsNotice[] = [];
  @property({ attribute: false }) onAction?: () => void | Promise<void>;

  override render(): TemplateResult {
    return html`
      <section class="panel" aria-label=${this.heading || messages.t("panel")}>
        <header class="section-heading">
          <div class="heading-copy">
            ${this.heading === "" ? nothing : html`<h2>${this.heading}</h2>`}
            ${this.scope === "" ? nothing : html`<p class="scope">${this.scope}</p>`}
            <div class="description"><slot name="description">${this.description}</slot></div>
          </div>
          <div class="heading-actions"><slot name="actions">${this.renderDefaultAction()}</slot></div>
        </header>
        ${this.renderNoticeStack()}
        <div class="content"><slot></slot></div>
      </section>
    `;
  }

  private renderDefaultAction(): TemplateResult | typeof nothing {
    if (this.actionLabel === "") return nothing;
    return html`
      <button
        class="secondary ui-button ui-button--action"
        title=${this.actionTitle || this.actionLabel}
        ?disabled=${this.actionDisabled}
        @click=${() => { void this.onAction?.(); }}
      >${this.actionLabel}</button>
    `;
  }

  private renderNoticeStack(): TemplateResult | typeof nothing {
    if (this.notices.length === 0) return nothing;
    return html`
      <div class="notice-stack" aria-label=${messages.t("notices")}>
        ${this.notices.map((notice) => this.renderNotice(notice))}
      </div>
    `;
  }

  private renderNotice(notice: SettingsNotice): TemplateResult {
    const tone = settingsNoticeTone(notice);
    const role = notice.role ?? defaultNoticeRole(tone);
    const title = notice.title;
    return html`
      <article class=${`notice ui-notice ${tone}`} role=${role}>
        ${title === undefined || title === "" ? nothing : html`<strong class="notice-title">${title}</strong>`}
        <div class="notice-content">${notice.content}</div>
      </article>
    `;
  }

  static override styles = [uiButtonStyles, uiNoticeStyles, css`
    :host { display: block; }
    .panel { display: block; }
    .section-heading { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; padding: 16px; border-bottom: 1px solid var(--pi-border-muted); background: var(--pi-surface); }
    :host([compact]) .section-heading { display: flex; flex-wrap: wrap; align-items: center; padding-block: 8px; gap: 8px; }
    .heading-copy { display: grid; gap: 6px; min-width: 0; }
    .heading-actions { flex: 0 0 auto; display: flex; align-items: center; gap: 8px; }
    h2 { margin: 0; font-size: 17px; line-height: 1.25; }
    .scope, .description { color: var(--pi-muted); line-height: 1.45; overflow-wrap: anywhere; }
    .scope { margin: 0; font-size: 12px; }
    .description ::slotted(*) { margin: 0; }
    .secondary { flex: 0 0 auto; }
    .notice-stack { display: grid; gap: 1px; }
    .notice-title { display: block; margin-bottom: 4px; color: inherit; }
    .notice-content { min-width: 0; }
    code { border: 1px solid var(--pi-border-muted); border-radius: 5px; background: var(--pi-bg); padding: 1px 4px; color: var(--pi-text); font: 12px var(--pi-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace); overflow-wrap: anywhere; }
    .content { display: grid; gap: 0; min-width: 0; }
    .content ::slotted(*) { min-width: 0; }

    @media (max-width: 760px) {
      .section-heading { display: grid; gap: 12px; }
      .heading-actions { justify-self: start; }
    }
  `];
}

function defaultNoticeRole(tone: SettingsNoticeTone): SettingsNoticeRole {
  switch (tone) {
    case "error": return "alert";
    case "success": return "status";
    case "warning":
    case "info": return "note";
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "settings-panel-frame": SettingsPanelFrame;
  }
}

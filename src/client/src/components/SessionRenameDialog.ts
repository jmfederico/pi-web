import { LocalizationController } from "../localization/browser";
import { sessionRenameMessages as messages } from "../sessionRenameMessages";
import { stylesheetIntegrationCapability } from "../plugins/styles";
import { LitElement, css, html, type PropertyValues } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { normalizeSessionDisplayName } from "../../../shared/sessionDisplayName";
import "./ModalSurface";
import { uiDialogStyles, uiFormStyles } from "./ui/dialogStyles";

/**
 * One dialog instance renames one session; the host closes it on success.
 *
 * The stored name is the label the session list shows, so the input starts from
 * it and the same normalization the server applies decides whether Save is
 * available. Submitting rejects back into this dialog, keeping the typed name
 * and the failure visible for a retry.
 */
@customElement("session-rename-dialog")
export class SessionRenameDialog extends LitElement {
  constructor() {
    super();
    stylesheetIntegrationCapability.createController(this);
    new LocalizationController(this);
  }

  /** Empty for a session that has no stored name and lists under its first message. */
  @property({ attribute: false }) initialName = "";
  /** Closes the dialog on success; rejects to show the failure and enable retry. */
  @property({ attribute: false }) onSubmit?: (name: string) => Promise<void>;
  @property({ attribute: false }) onCancel?: () => void;

  @state() private name = "";
  @state() private submitting = false;
  @state() private saveError: string | undefined;

  protected override willUpdate(changed: PropertyValues<this>): void {
    if (changed.has("initialName")) this.name = this.initialName;
  }

  private readonly selectInitialName = {
    once: true,
    handleEvent(event: FocusEvent): void {
      // Safari may focus a text field on select(). Let the modal capture its
      // return target before selecting the name.
      if (event.currentTarget instanceof HTMLInputElement) event.currentTarget.select();
    },
  };

  private submittedName(): string | undefined {
    const name = normalizeSessionDisplayName(this.name);
    return name === undefined || name === this.initialName ? undefined : name;
  }

  private readonly cancel = (): void => {
    if (!this.submitting) this.onCancel?.();
  };

  private async submit(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    const name = this.submittedName();
    if (this.submitting || name === undefined || this.onSubmit === undefined) return;
    this.submitting = true;
    this.saveError = undefined;
    try {
      await this.onSubmit(name);
    } catch (error) {
      this.saveError = error instanceof Error ? error.message : String(error);
    } finally {
      this.submitting = false;
    }
  }

  override render() {
    const title = messages.t("title");
    return html`
      <modal-surface .onClose=${this.cancel} .busy=${this.submitting} .initialFocus=${"input"} .label=${title}>
        <form class="ui-form" @submit=${(event: SubmitEvent) => { void this.submit(event); }}>
          <header class="ui-dialog-header">
            <strong class="ui-dialog-title">${title}</strong>
            <button class="ui-button ui-button--icon" type="button" ?disabled=${this.submitting} @click=${this.cancel} aria-label=${messages.t("closeRename")}>×</button>
          </header>
          <div class="ui-dialog-body ui-form-body">
            ${this.saveError === undefined ? null : html`<div class="ui-form-error" role="alert">${messages.t("renameFailed", { error: this.saveError })}</div>`}
            <div class="ui-form-field">
              <label for="session-name">${messages.t("nameLabel")}</label>
              <input class="ui-input" id="session-name" name="name" type="text" dir="auto" autocomplete="off" aria-describedby="session-name-help" ?readonly=${this.submitting} .value=${this.name} @focus=${this.selectInitialName} @input=${(event: InputEvent) => { if (event.target instanceof HTMLInputElement) this.name = event.target.value; }} />
              <small id="session-name-help" class="hint">${messages.t("nameHelp")}</small>
            </div>
          </div>
          <footer class="ui-dialog-footer">
            <button class="ui-button" type="button" ?disabled=${this.submitting} @click=${this.cancel}>${messages.t("cancel")}</button>
            <button class="ui-button ui-button--primary" type="submit" ?disabled=${this.submitting || this.submittedName() === undefined || this.onSubmit === undefined}>${this.submitting ? messages.t("renaming") : messages.t("rename")}</button>
          </footer>
        </form>
      </modal-surface>
    `;
  }

  static override styles = [uiDialogStyles, uiFormStyles, css`
    :host { --ui-dialog-width: 420px; }
    .hint { color: var(--pi-muted); margin: 0; }
  `];
}

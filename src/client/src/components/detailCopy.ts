import { html, nothing, type ReactiveController, type ReactiveControllerHost } from "lit";
import { writeClipboardText } from "../clipboard";
import type { DetailCopyTarget } from "../navigationCopy";
import { projectWorkspaceMessages as messages } from "../projectWorkspaceMessages";

interface DetailCopyFeedback {
  occurrence: number;
  key: string;
  copied: boolean;
  readonly message: string;
}

/** Clipboard execution and feedback for navigation menus and assignable actions. */
export class DetailCopyController implements ReactiveController {
  private result: DetailCopyFeedback | undefined;
  private resetTimer: ReturnType<typeof setTimeout> | undefined;
  private operation = 0;

  constructor(private readonly host: ReactiveControllerHost, private readonly successDuration = 1200) {
    host.addController(this);
  }

  get feedback(): DetailCopyFeedback | undefined { return this.result; }

  hostDisconnected(): void {
    this.operation += 1;
    clearTimeout(this.resetTimer);
    this.result = undefined;
  }

  dismiss(feedback: DetailCopyFeedback): void {
    if (this.result !== feedback) return;
    clearTimeout(this.resetTimer);
    this.result = undefined;
    this.host.requestUpdate();
  }

  render(target: DetailCopyTarget, action: string, presentation: "icon" | "menu-item" = "icon") {
    const feedback = this.result?.key === target.key ? this.result : undefined;
    const copied = feedback?.copied === true;
    const label = copied ? feedback.message : action;
    return html`
      <button type="button" class=${presentation === "icon" ? "ui-button ui-button--compact ui-button--icon detail-copy" : "ui-button ui-menu-item"} title=${label} aria-label=${label} @click=${() => { void this.copy(target); }}>
        ${presentation === "icon" ? html`<span aria-hidden="true">${copied ? "✓" : "⧉"}</span>` : label}
      </button>
      ${feedback?.copied === false ? html`<span class="action-menu-description action-menu-error" role="alert">${feedback.message}</span>` : nothing}
    `;
  }

  async copy(target: DetailCopyTarget): Promise<void> {
    const occurrence = ++this.operation;
    const copied = await writeClipboardText(target.text());
    if (occurrence !== this.operation) return;
    clearTimeout(this.resetTimer);
    const feedback = {
      occurrence, key: target.key, copied,
      get message() { return messages.t(copied ? "copied" : "copyDetailFailed"); },
    };
    this.result = feedback;
    this.host.requestUpdate();
    if (copied) this.resetTimer = setTimeout(() => { this.dismiss(feedback); }, this.successDuration);
  }
}

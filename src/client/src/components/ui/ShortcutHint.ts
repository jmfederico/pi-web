import { css, html, LitElement, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { formatShortcut } from "../../keyboardShortcuts";

type Labels = ReadonlyMap<string, string>;

// Request the nearest shell's labels across shadow boundaries. Separate app
// instances and detached controls never share a window-level subscription.
class RequestShortcutHints extends Event {
  constructor(readonly subscribe: (provider: ShortcutHintProvider) => void) {
    super("pi-web-request-shortcut-hints", { bubbles: true, composed: true });
  }
}

export class ShortcutHintProvider {
  private readonly subscribers = new Set<(labels: Labels | undefined) => void>();
  private labels: Labels | undefined;

  constructor(host: HTMLElement) {
    host.addEventListener("pi-web-request-shortcut-hints", (event) => {
      if (!(event instanceof RequestShortcutHints)) return;
      event.stopPropagation();
      event.subscribe(this);
    });
  }

  subscribe(update: (labels: Labels | undefined) => void): () => void {
    this.subscribers.add(update);
    update(this.labels);
    return () => { this.subscribers.delete(update); };
  }

  show(labels: Labels | undefined): void {
    this.labels = labels;
    for (const update of this.subscribers) update(labels);
  }
}

@customElement("shortcut-hint")
export class ShortcutHint extends LitElement {
  @property() action = "";
  @state() private labels: Labels | undefined;
  private unsubscribe: (() => void) | undefined;

  override connectedCallback(): void {
    super.connectedCallback();
    this.dispatchEvent(new RequestShortcutHints((provider) => {
      this.unsubscribe = provider.subscribe((labels) => { this.labels = labels; });
    }));
  }

  override disconnectedCallback(): void {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.labels = undefined;
    super.disconnectedCallback();
  }

  override render() {
    const shortcut = this.labels?.get(this.action);
    return shortcut === undefined ? nothing : html`<kbd aria-hidden="true" dir="ltr">${formatShortcut(shortcut)}</kbd>`;
  }

  static override styles = css`
    :host { position: absolute; inset-block-start: 1px; inset-inline-end: 2px; z-index: 2; pointer-events: none; }
    kbd {
      display: block; box-sizing: border-box; min-width: 18px; padding: 1px 4px;
      background: var(--pi-selection-bg); color: var(--pi-accent); border: 1px solid var(--pi-accent-border);
      border-radius: 5px; box-shadow: 0 1px 3px #0003; white-space: nowrap; text-align: center;
      font: 600 11px/14px var(--pi-mono, monospace); text-transform: none; letter-spacing: normal;
    }
  `;
}

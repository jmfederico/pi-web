import { css, html, LitElement, nothing } from "lit";
import { customElement, property } from "lit/decorators.js";
import { formatShortcut, type ShortcutHints } from "../../keyboardShortcuts";

/** Read-only shortcut help. The caller owns focus, dispatch and dismissal. */
@customElement("shortcut-hints")
export class ShortcutHintsView extends LitElement {
  @property({ attribute: false }) hints: ShortcutHints | undefined;

  private observer: ResizeObserver | undefined;

  protected override updated(): void {
    this.observer?.disconnect();
    const section = this.renderRoot.querySelector("section");
    if (!section) return;
    // Only an overflowing list needs to intercept input over the underlying UI.
    const syncOverflow = () => { section.toggleAttribute("data-scrollable", section.scrollHeight > section.clientHeight); };
    syncOverflow();
    this.observer = new ResizeObserver(syncOverflow);
    this.observer.observe(section);
    this.observer.observe(section.lastElementChild ?? section);
  }

  override disconnectedCallback(): void {
    this.observer?.disconnect();
    super.disconnectedCallback();
  }

  override render() {
    const hints = this.hints;
    return html`<div role="status" aria-atomic="true">
      ${hints === undefined ? nothing : html`
        <section @mousedown=${(event: MouseEvent) => { event.preventDefault(); }}>
          <kbd dir="ltr">${formatShortcut(hints.prefix)}</kbd>
          <ul>${hints.choices.map(({ title, shortcut }) => html`
            <li><kbd dir="ltr">${formatShortcut(shortcut)}</kbd><span>${title}</span></li>
          `)}</ul>
        </section>`}
    </div>`;
  }

  static override styles = css`
    :host { pointer-events: none; }
    section {
      box-sizing: border-box; position: fixed; inset-inline: 12px; bottom: min(25dvh, 140px);
      z-index: 10; margin-inline: auto; max-width: 42rem; max-height: 70dvh; overflow: auto;
      display: flex; align-items: start; gap: 12px; padding: 12px;
      background: var(--pi-surface); color: var(--pi-text); font: 13px/1.4 var(--pi-font, system-ui);
      border: 1px solid var(--pi-border); border-radius: 10px; box-shadow: 0 4px 20px #0003;
    }
    section[data-scrollable] { pointer-events: auto; overscroll-behavior: contain; }
    ul { flex: 1; min-width: 0; display: grid; grid-template-columns: repeat(auto-fit, minmax(min(11rem, 100%), 1fr)); gap: 8px; padding: 0; margin: 0; }
    li { display: flex; align-items: baseline; gap: 8px; overflow-wrap: anywhere; }
    kbd { border: 1px solid var(--pi-border); border-radius: 5px; background: var(--pi-bg); padding: 2px 6px; font: 12px var(--pi-mono, monospace); }
    section > kbd { background: var(--pi-selection-bg); color: var(--pi-accent); border-color: var(--pi-accent-border); }
  `;
}

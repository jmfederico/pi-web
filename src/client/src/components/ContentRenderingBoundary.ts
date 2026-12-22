import { LitElement, html, type PropertyValues, type TemplateResult } from "lit";
import { customElement, property } from "lit/decorators.js";
import { VisibleContentController } from "../formatting/deferredContent";

/** Keep host directives inside their Lit runtime; plugin callers only pass plain templates. */
@customElement("pi-web-content-rendering-boundary")
export class ContentRenderingBoundary extends LitElement {
  @property() source = "";
  @property({ attribute: false }) renderContent: (() => TemplateResult) | undefined;
  @property({ attribute: false }) observe: ((listener: () => void) => () => void) | undefined;
  private releaseObserver: (() => void) | undefined;
  private boundObserver: typeof this.observe;
  private content: TemplateResult | undefined;
  private displayedSource = "";
  private dirty = true;
  private scheduled = false;
  private layoutChanged = false;
  private readonly enhancement = new VisibleContentController(this, () => { this.requestUpdate(); },
    () => this.querySelector(".content-rendering-body") ?? undefined);

  protected override createRenderRoot(): HTMLElement {
    // Keep Markdown in the consumer's styling scope instead of adding a shadow root.
    return this;
  }

  protected override willUpdate(changes: PropertyValues<this>): void {
    if (this.isConnected && this.boundObserver !== this.observe) {
      this.releaseObserver?.();
      this.boundObserver = this.observe;
      this.releaseObserver = this.observe?.(this.invalidate);
    }
    if (changes.has("source") || changes.has("renderContent")) this.invalidate();
  }

  private readonly invalidate = (): void => {
    this.enhancement.cancel();
    this.scheduled = false;
    this.dirty = true;
    this.requestUpdate();
  };

  override connectedCallback(): void {
    super.connectedCallback();
    this.requestUpdate();
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.releaseObserver?.();
    this.releaseObserver = undefined;
    this.boundObserver = undefined;
    this.scheduled = false;
    this.dirty = true;
  }

  protected override updated(): void {
    if (this.layoutChanged) {
      this.layoutChanged = false;
      queueMicrotask(() => {
        if (this.isConnected) this.dispatchEvent(new CustomEvent("content-layout-changed", { bubbles: true, composed: true }));
      });
    }
    if (!this.dirty || this.scheduled || this.renderContent === undefined) return;
    this.scheduled = true;
    this.enhancement.request(() => {
      const body = this.querySelector<HTMLElement>(".content-rendering-body");
      if (body !== null) this.dispatchEvent(new CustomEvent("content-layout-changing", { detail: body, bubbles: true, composed: true }));
      try {
        this.content = this.renderContent?.();
        this.displayedSource = this.source;
      } catch (error) {
        console.warn("Markdown content enhancement failed; source remains available", error);
        this.content = undefined;
        this.displayedSource = "";
      }
      // Do not retry a failing contribution on every unrelated host update.
      this.scheduled = false;
      this.dirty = false;
      this.layoutChanged = true;
      this.requestUpdate();
    });
  }

  override render(): TemplateResult {
    const continuation = this.source.startsWith(this.displayedSource);
    return html`<div class="content-rendering-body" dir="auto"><div style=${continuation ? "display: contents" : "display: none"}>${this.content}</div><span style="white-space: pre-wrap; overflow-wrap: anywhere">${this.source.slice(continuation ? this.displayedSource.length : 0)}</span></div>`;
  }
}

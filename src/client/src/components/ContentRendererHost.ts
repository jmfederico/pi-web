import { stylesheetIntegrationCapability } from "../plugins/styles";
import { localization, LocalizationController } from "../localization/browser";
import definitions from "./contentRenderer.messages";
import { LitElement, css, html, nothing, type PropertyValues, type TemplateResult } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { repeat } from "lit/directives/repeat.js";
import { targetDepths } from "../plugins/callbackTarget";
import { defaultContentRendererChoice, type ContentRendererChoice, type ContentRenderScope, type HostContentRenderer } from "../plugins/contentRenderers";
import { renderIntentMemory } from "../formatting/renderIntentMemory";
import { writeClipboardText } from "../clipboard";
import type { CodeBlockSourcePolicy } from "../formatting/codeBlockPolicy";
import { codeBlockFrameStyles } from "./codeBlockFrameStyles";
import { VisibleContentController } from "../formatting/deferredContent";

const messages = localization.registerMessages("core.content-renderer", definitions);
const copyMessage = { idle: "copySource", copied: "copiedSource", failed: "copyFailed" } as const;

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return value !== null && typeof value === "object" && "then" in value && typeof value.then === "function";
}

function isTemplateResult(value: unknown): value is TemplateResult {
  return value !== null && typeof value === "object" && "_$litType$" in value;
}

/** Owns source access independently of the plugin's rendering success. */
@customElement("pi-web-content-renderer")
export class ContentRendererHost extends LitElement {
  constructor() {
    super();
    new LocalizationController(this);
    stylesheetIntegrationCapability.createController(this);
  }

  // Chat-private source controls; public plugin consumers retain legacy defaults.
  @property({ attribute: false }) codeBlocks: CodeBlockSourcePolicy | undefined;
  @property({ type: Boolean, reflect: true, attribute: "external-controls" }) externalControls = false;
  @property() text = "";
  @property() machineId: string | undefined;
  @property() language: string | undefined;
  @property() filePath: string | undefined;
  private explicitChoice = false;
  private activateSelected = false;
  @property() intentKey: string | undefined;
  private restoreIntent = true;
  @property({ attribute: false }) choices: readonly ContentRendererChoice[] = [];
  // Host-private dependency token: grammar eligibility can change without a new renderer.
  @property({ attribute: false }) renderingRevision: unknown;
  @property() rendererId: string | undefined;
  @property({ type: Boolean }) allowManualPreview = false;
  @state() private manuallyActivated = false;
  @state() private selectedId: string | undefined;
  @property({ attribute: false }) callbackScope: ContentRenderScope | undefined;
  private renderer: HostContentRenderer | undefined;
  @state() private raw = false;
  @state() private failure: "previewFailed" | undefined;
  @state() private copyStatus: keyof typeof copyMessage = "idle";
  private controller: AbortController | undefined;
  private preview: TemplateResult | undefined;
  private previewScheduled = false;
  private displayedPreview: TemplateResult | undefined;
  /** Outgoing body height, held so a shorter loading view cannot clamp transcript scroll. */
  private reservedContentHeight: number | undefined;
  private reservationPending = false;
  private reservationEpoch = 0;
  private readonly enhancement = new VisibleContentController(this, () => {
    // Scrolling offscreen keeps a started preview: swapping back to source
    // changes its height, which can move it into view again and loop.
    if (!this.enhancement.revealed) this.cancelPreview();
    this.requestUpdate();
  });

  protected override willUpdate(changes: PropertyValues<this>): void {
    const identityChanged = this.restoreIntent || changes.has("intentKey") || changes.has("text");
    if (identityChanged) {
      this.activateSelected = false;
      const intent = this.intentKey === undefined ? undefined : renderIntentMemory.read(this.intentKey, this.text, this.choices.map(({ id }) => id));
      this.selectedId = intent?.rendererId;
      this.explicitChoice = intent !== undefined;
      this.raw = intent?.raw ?? false;
      this.manuallyActivated = intent !== undefined && !intent.raw;
      this.restoreIntent = false;
      this.renderer = undefined;
      this.cancelPreview();
    }
    const requestedId = (this.externalControls ? this.rendererId : undefined) ?? (this.explicitChoice ? this.selectedId : undefined);
    const choice = this.choices.find(({ id }) => id === requestedId) ?? defaultContentRendererChoice(this.choices);
    this.selectedId = choice?.id;
    if (changes.has("text") || changes.has("machineId") || changes.has("language") || changes.has("filePath") || this.renderer !== choice?.renderer) {
      if (!identityChanged) this.manuallyActivated = false;
      this.renderer = choice?.renderer;
      this.cancelPreview();
      this.failure = undefined;
      this.copyStatus = "idle";
    }
    const previousScope = changes.get("callbackScope");
    if (changes.has("renderingRevision") || (changes.has("callbackScope")
      && (targetDepths.some((id) => previousScope?.target[id] !== this.callbackScope?.target[id])
        || previousScope?.workspace !== this.callbackScope?.workspace || previousScope?.signal !== this.callbackScope?.signal
        || previousScope?.metadataOnly !== this.callbackScope?.metadataOnly))) {
      // Refresh output/failures without discarding explicit activation or Raw intent.
      this.cancelPreview();
      this.failure = undefined;
    }
    if (this.activateSelected) {
      this.manuallyActivated = true;
      this.activateSelected = false;
    }
    if (this.externalControls) this.manuallyActivated = this.allowManualPreview;
    this.preserveContentHeight();
  }

  /** True when the next render shows source instead of a preview body. */
  private get showingSource(): boolean {
    return !this.previewActive || this.preview === undefined || this.failure !== undefined;
  }

  /** Source is on screen only while the selected preview element is still being created. */
  private get previewStarting(): boolean {
    return this.previewActive && this.preview === undefined && this.failure === undefined;
  }

  /**
   * Keep the current body height across a view change. Highlighted source is
   * replaced by a one-line diagram status before the image exists; that
   * collapse clamps scroll and leaves the reader higher in the transcript.
   * Async previews hold the reservation with content-layout-pending until
   * content-layout-settled. Synchronous views release on the next frame.
   */
  private preserveContentHeight(): void {
    if (!this.hasUpdated) return;
    const content = this.renderRoot.querySelector("#content");
    if (!(content instanceof HTMLElement)) return;
    const domIsSource = content.querySelector(".preview") === null;
    if (domIsSource === this.showingSource) return;
    // The highlighted view is briefly replaced by source before the diagram
    // element exists. Keep the first measurement so that intermediate source
    // cannot change the reserved height.
    this.reservationPending = false;
    this.reservationEpoch += 1;
    if (this.reservedContentHeight !== undefined) return;
    const height = Math.ceil(content.getBoundingClientRect().height);
    if (height <= 0) return;
    this.reservedContentHeight = height;
  }

  private releaseReservedContent(): void {
    this.reservationEpoch += 1;
    this.reservationPending = false;
    if (this.reservedContentHeight === undefined) return;
    this.reservedContentHeight = undefined;
    this.requestUpdate();
  }

  private reservationEventCurrent(event: Event): boolean {
    const content = this.renderRoot.querySelector("#content");
    return event.target instanceof Node && content?.contains(event.target) === true;
  }

  private holdReservedContent(event: Event): void {
    if (this.reservedContentHeight === undefined || !this.reservationEventCurrent(event)) return;
    event.stopPropagation();
    this.reservationPending = true;
  }

  private settleReservedContent(event: Event): void {
    if (this.reservedContentHeight === undefined || !this.reservationEventCurrent(event)) return;
    event.stopPropagation();
    this.releaseReservedContent();
  }

  private armContentReservationRelease(): void {
    if (this.reservedContentHeight === undefined || this.reservationPending || this.previewStarting) return;
    const epoch = this.reservationEpoch;
    requestAnimationFrame(() => {
      if (this.reservationEpoch !== epoch || this.reservationPending || this.previewStarting) return;
      this.releaseReservedContent();
    });
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.restoreIntent = true;
    this.manuallyActivated = false;
    this.cancelPreview();
    this.reservationEpoch += 1;
    this.reservationPending = false;
    this.reservedContentHeight = undefined;
  }

  override connectedCallback(): void {
    this.restoreIntent = true;
    super.connectedCallback();
    this.requestUpdate();
  }

  private cancelPreview(): void {
    this.enhancement.cancel();
    this.previewScheduled = false;
    this.controller?.abort();
    this.controller = undefined;
    this.preview = undefined;
  }

  private remember(raw: boolean): void {
    if (this.intentKey !== undefined && this.selectedId !== undefined) {
      renderIntentMemory.choose(this.intentKey, this.text, { rendererId: this.selectedId, raw });
    }
  }

  private selectRenderer(id: string): void {
    this.selectedId = id;
    this.explicitChoice = true;
    // A named view click explicitly authorizes manual rendering, including from Raw.
    this.activateSelected = true;
    this.raw = false;
    this.failure = undefined;
    this.cancelPreview();
    this.remember(false);
    this.requestUpdate();
  }

  private setRaw(raw: boolean): void {
    this.remember(raw);
    if (this.raw === raw && (raw || (this.manuallyActivated && this.failure === undefined))) return;
    this.raw = raw;
    this.manuallyActivated = !raw;
    if (!raw) this.failure = undefined;
    this.cancelPreview();
  }

  private renderPreview(): TemplateResult | undefined {
    if (this.preview !== undefined || this.renderer === undefined || this.failure !== undefined) return this.preview;
    const controller = new AbortController();
    this.controller = controller;
    const fail = (error: unknown): void => {
      if (controller.signal.aborted || this.controller !== controller) return;
      console.warn(`Content renderer ${this.renderer?.id ?? "unknown"} failed`, error);
      this.failure = "previewFailed";
      this.cancelPreview();
    };
    try {
      const preview: unknown = this.renderer.render({ text: this.text, signal: controller.signal, fail,
        ...(this.machineId === undefined ? {} : { machineId: this.machineId }),
        ...(this.language === undefined ? {} : { language: this.language }),
        ...(this.filePath === undefined ? {} : { filePath: this.filePath }),
      }, this.callbackScope);
      // Plugin JS may violate the synchronous public contract. Consume a
      // rejected promise as well, so fallback never leaves an unhandled error.
      if (isPromiseLike(preview)) void Promise.resolve(preview).catch(fail);
      if (!isTemplateResult(preview)) throw new Error("Content renderer must return a Lit template synchronously");
      if (!controller.signal.aborted) this.preview = preview;
    } catch (error) {
      fail(error);
    }
    return this.preview;
  }

  private async copy(): Promise<void> {
    const text = this.text;
    const copied = await writeClipboardText(text);
    if (this.isConnected && text === this.text) this.copyStatus = copied ? "copied" : "failed";
  }

  private get previewActive(): boolean {
    // Visibility gates starting a preview; a started one needs only to stay revealed.
    const shown = this.preview === undefined ? this.enhancement.visible : this.enhancement.revealed;
    return shown && !this.raw
      && (this.renderer?.renderMode === "automatic" || this.allowManualPreview || this.manuallyActivated);
  }

  protected override updated(): void {
    const displayedPreview = this.previewActive ? this.preview : undefined;
    if (displayedPreview !== this.displayedPreview) {
      this.displayedPreview = displayedPreview;
      // Newly mounted renderer elements still have a Lit update queued. A
      // synchronous geometry read here can clamp scrolling against their empty
      // DOM before their source appears, even if the final height is unchanged.
      queueMicrotask(() => {
        if (this.isConnected) this.dispatchEvent(new CustomEvent("content-layout-changed", { bubbles: true, composed: true }));
      });
    }
    this.armContentReservationRelease();
    if (!this.previewActive) {
      this.cancelPreview();
      return;
    }
    if (this.preview !== undefined || this.failure !== undefined || this.renderer === undefined || this.previewScheduled) return;
    this.previewScheduled = true;
    this.enhancement.request(() => {
      this.previewScheduled = false;
      if (!this.previewActive) return;
      this.renderPreview();
      this.requestUpdate();
    });
  }

  override render() {
    const preview = this.previewActive ? this.preview : undefined;
    const diagnostic = this.failure;
    const copyLabel = messages.t(copyMessage[this.copyStatus]);
    const showingRaw = this.showingSource;
    const sourceClass = this.codeBlocks?.overflow === "wrap" ? "source-wrap" : "source-scroll";
    const reserved = this.reservedContentHeight;
    return html`<div class=${this.externalControls ? "" : "code-block-frame"}>
      ${this.externalControls ? null : html`<div class="controls code-block-header" role="group" aria-label=${messages.t("controls")}>
        <div class="views" data-ui-context="content-views">
          ${repeat(this.choices, ({ id }) => id, ({ id, label, renderer }) => html`
            <button type="button" class="ui-button ui-button--compact ui-choice" aria-controls="content" data-selected=${id === this.selectedId && !showingRaw} aria-pressed=${id === this.selectedId && !showingRaw} @click=${() => { this.selectRenderer(id); }}>${renderer.title ?? label}</button>
          `)}
          ${this.renderer === undefined ? null : html`
            <button type="button" class="ui-button ui-button--compact ui-choice" aria-controls="content" data-selected=${showingRaw} aria-pressed=${showingRaw} @click=${() => { this.setRaw(true); }}>${messages.t("raw")}</button>
          `}
        </div>
        ${this.codeBlocks?.copy === false ? null : html`
          <button class="copy code-block-copy ui-button ui-button--icon ui-button--compact" type="button" title=${copyLabel} aria-label=${copyLabel} @click=${() => { void this.copy(); }}><span aria-hidden="true">${this.copyStatus === "copied" ? "✓" : "⧉"}</span></button>
          <span class="sr-only" role="status">${this.copyStatus === "idle" ? "" : copyLabel}</span>
        `}
      </div>`}
      <div id="content" style=${reserved === undefined ? nothing : `box-sizing:border-box;min-height:${String(reserved)}px`}
        @content-layout-pending=${(event: Event) => { this.holdReservedContent(event); }} @content-layout-settled=${(event: Event) => { this.settleReservedContent(event); }}>
        ${diagnostic === undefined ? null : html`<p role="status">${messages.t(diagnostic)}</p>`}
        ${showingRaw
          ? this.codeBlocks?.presentation === "plain"
            ? html`<div class=${`plain-code-block ${sourceClass}`} tabindex="0" dir="ltr" aria-label=${messages.t("rawSource")}>${this.text}</div>`
            : html`<pre class=${sourceClass} tabindex="0" dir="ltr" aria-label=${messages.t("rawSource")}><code>${this.text}</code></pre>`
          : html`<div class="preview" tabindex="0" aria-label=${messages.t("renderedContent")}>${preview}</div>`}
      </div>
    </div>`;
  }

  static override styles = [codeBlockFrameStyles, css`
    @layer pi-web-base {
      /* Keep natural height so the surrounding flex viewer owns the scroll range. */
      :host { display: block; flex-shrink: 0; margin: 0 0 10px; min-width: 0; color: var(--pi-text); }
      :host([external-controls]) { margin: 0; background: var(--pi-bg); }
      #content { border-radius: 0 0 7px 7px; }
      .code-block-header { flex-wrap: nowrap; padding-inline-start: 0; }
      .views { display: flex; flex: 1 1 0; min-width: 0; overflow-x: auto; overflow-y: hidden; overscroll-behavior-x: contain; scrollbar-width: thin; }
      .views > button { flex: 0 0 auto; white-space: nowrap; }
      .ui-button[aria-pressed="true"] { color: var(--pi-text); background: var(--pi-surface-hover); }
      :is(button, pre, .plain-code-block, .preview):focus-visible { outline: 2px solid var(--pi-accent); outline-offset: -2px; }
      pre { overflow: auto; white-space: pre; text-align: left; direction: ltr; padding: 12px; margin: 0; }
      /* Raw-source policy must not restyle elements produced by a plugin preview. */
      #content > .plain-code-block { padding: 12px; white-space: pre-wrap; overflow-wrap: anywhere; }
      #content > pre.source-wrap { overflow: visible; white-space: pre-wrap; overflow-wrap: anywhere; }
      #content > .plain-code-block.source-scroll { overflow: auto; white-space: pre; overflow-wrap: normal; }
      code { font: 13px/1.5 var(--pi-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace); }
      .preview { overflow: auto; padding: 12px; }
      p { color: var(--pi-muted); margin: 0; padding: 10px 12px; font: 12px/1.5 var(--pi-font, system-ui, sans-serif); }
      .sr-only { position: absolute; width: 1px; height: 1px; padding: 0; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
    }
  `];
}

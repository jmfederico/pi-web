import { LocalizationController } from "../localization/browser";
import { promptEditorMessages as messages } from "../promptEditorMessages";
import { defaultKeymap, history, historyKeymap, indentWithTab, insertNewlineAndIndent } from "@codemirror/commands";
import { markdown, deleteMarkupBackward, insertNewlineContinueMarkup } from "@codemirror/lang-markdown";
import { EditorSelection, EditorState, Compartment } from "@codemirror/state";
import { drawSelection, EditorView, keymap } from "@codemirror/view";
import { defaultHighlightStyle, indentOnInput, indentUnit, syntaxHighlighting } from "@codemirror/language";
import { stylesheetIntegrationCapability } from "../plugins/styles";
import { ComposerModelControls, type ComposerModelControlTarget } from "../plugins/composerModelControls";
import type { ComposerModelControlContribution, PluginConversationTarget } from "../../../plugin-api";
import { isCreatingSessionId } from "../route";
import { LitElement, html, nothing, type PropertyValues, type TemplateResult } from "lit";
import { customElement, property, query, state } from "lit/decorators.js";
import { api, DEFAULT_WORKSPACE_ATTACHMENTS_FOLDER, type FileSuggestion, type PromptAttachment, type SessionModel, type SessionStatus, type SlashCommand } from "../api";
import type { PromptAttachmentDelivery, SessionRef } from "../../../shared/apiTypes";
import { capturePromptAttachments, effectivePromptAttachmentDelivery, isInlinePromptAttachment, promptAttachmentsCanUseInlineDelivery } from "../promptAttachmentCapture";
import { inputModeForDraft, inputModesEqual, type InputMode } from "../inputModes";
import { machineSessionKey } from "../machineKeys";
import type { StagedPromptChip } from "../promptChips";
import { detectPromptCompletionTrigger, fileCompletionInsertText, modelCompletionChoices, type PromptCompletionTrigger } from "../promptCompletions";
import { promptArgumentHintExtension, setPromptArgumentHint } from "../promptArgumentHint";
import { clearDraft, loadDraft, saveDraft } from "../promptDraftStorage";
import { clearStagedAttachments, loadStagedAttachments, saveStagedAttachments, type PendingAttachment } from "../promptAttachmentStaging";
import { loadAttachmentDelivery, saveAttachmentDelivery } from "../attachmentPreferences";
import { MOBILE_PROMPT_ENTER_MEDIA_QUERY, shouldUsePromptEnterShiftShortcut } from "../promptEnterBehavior";
import { composerSendShortcut, matchesComposerSend } from "../composerShortcuts";
import { normalizeShortcut, type ShortcutPreferenceConfig } from "../keyboardShortcuts";
import { promptEditorStyles, type CompletionItem } from "./shared";
import { renderAttachIcon, renderCameraIcon, renderPhotosIcon, renderSendIcon, renderQueueIcon, renderSteerIcon, renderStopIcon, renderThinkingGauge } from "./promptEditorIcons";
import { AnchoredPopupController } from "./anchoredPopup";
import { thinkingGauge, thinkingLevelLabel } from "../../../shared/thinkingLevels";
import "./AutocompleteMenu";

const COMMAND_COMPLETION_CACHE_MS = 60_000;
const FILE_COMPLETION_DEBOUNCE_MS = 150;
const FILE_COMPLETION_CACHE_MS = 5_000;
const MAX_FILE_COMPLETION_CACHE_ENTRIES = 32;

type FileCompletionTrigger = Extract<PromptCompletionTrigger, { kind: "file" }>;

interface CommandCompletionLookup {
  result?: { commands: SlashCommand[]; expiresAt: number };
}

function shouldShowAttachSourceMenu(): boolean {
  // Android needs an image-only input to offer photo-library sources. Other
  // platforms use their native chooser directly, including unknown devices;
  // pointer type does not tell us which native attachment sources are offered.
  return typeof navigator !== "undefined" && /Android/i.test(navigator.userAgent);
}

// The empty-prompt hint is CSS-generated content on the editable element, not a
// CodeMirror placeholder widget. Text nodes inside contenteditable can become
// iOS keyboard context, and a widget inside the empty line makes iOS place the
// caret after it; CodeMirror then moves the selection before it, which
// dismisses the native long-press edit menu.
function emptyDocumentContentAttributes(state: EditorState): Record<string, string> {
  return state.doc.length === 0 ? { "data-empty": "" } : {};
}

type PromptSendArgs = [text: string, streamingBehavior?: "steer" | "followUp", attachments?: PromptAttachment[], delivery?: PromptAttachmentDelivery, folder?: string, chips?: readonly StagedPromptChip[]];
// Returning `true` (synchronously or via Promise) confirms that the submission
// was accepted and the composer may clear the draft and staged attachments.
type PromptSendHandler = (...args: PromptSendArgs) => boolean | Promise<boolean>;

function isPlainEscape(event: KeyboardEvent): boolean {
  return event.key === "Escape" && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;
}

// Shared across PromptEditor instances so a composer remount (for example,
// switching workspaces and returning before a request settles) keeps the
// duplicate-submit guard and reconciles accepted drafts with the replacement
// editor.
const pendingSubmissionKeys = new Set<string>();
const mountedPromptEditors = new Set<PromptEditor>();

@customElement("prompt-editor")
export class PromptEditor extends LitElement {
  constructor() {
    super();
    stylesheetIntegrationCapability.createController(this);
    new LocalizationController(this, undefined, () => { this.editorLabelsDirty = true; });
  }

  @property({ type: Boolean }) disabled = false;
  @property({ attribute: false }) shortcuts: ShortcutPreferenceConfig = {};
  @property() defaultStreamingBehavior: "steer" | "followUp" = "steer";
  @property() sessionId?: string;
  @property() cwd?: string;
  @property() machineId = "local";
  @property() projectId?: string;
  @property() workspaceId?: string;
  /**
   * Workspace-effective folder for the "save to folder" attachment delivery.
   * Shown in the delivery label and sent explicitly with the save request, so
   * the save destination is always the folder the label advertised.
   */
  @property() attachmentsFolder = DEFAULT_WORKSPACE_ATTACHMENTS_FOLDER;
  @property({ attribute: false }) chatNavigation: TemplateResult | undefined;
  @property({ type: Boolean }) canSteer = false;
  @property({ type: Boolean }) isCompacting = false;
  @property({ type: Boolean }) canStop = false;
  @property({ attribute: false }) status?: SessionStatus;
  @property({
    attribute: false,
    hasChanged: (next: readonly ComposerModelControlContribution[], previous: readonly ComposerModelControlContribution[] | undefined) =>
      previous === undefined || next.length !== previous.length || next.some((control, index) => previous[index] !== control),
  }) modelControls: readonly ComposerModelControlContribution[] = [];
  @property({ type: Boolean }) sending = false;
  @property({ attribute: false }) promptChips: readonly StagedPromptChip[] = [];
  @property({ attribute: false }) onRemoveChip?: (chip: StagedPromptChip) => void;
  @property({ attribute: false }) onSend?: PromptSendHandler;
  @property({ attribute: false }) onFocusSessions?: () => void;
  @property({ attribute: false }) onStop?: () => void;
  @property({ attribute: false }) onSelectModel?: () => void;
  @property({ attribute: false }) onSelectThinking?: () => void;
  @property({ attribute: false }) availableThinkingLevels: readonly string[] = [];
  @query(".markdown-editor") private editorHost?: HTMLDivElement;
  @query(".attachment-input") private attachmentInput?: HTMLInputElement;
  @query(".attachment-image-input") private attachmentImageInput?: HTMLInputElement;
  @query(".attachment-camera-input") private attachmentCameraInput?: HTMLInputElement;
  @query(".attach-source-panel") private attachSourcePanel?: HTMLDivElement;
  @query(".editor-attach") private attachButton?: HTMLButtonElement;
  // `draft` is the live document text but is intentionally NOT reactive: it
  // changes on every keystroke and the visible text is owned by CodeMirror, not
  // by Lit's render. Re-rendering the surrounding template on each keystroke is
  // wasted work and, on iOS, can interrupt an in-progress touch gesture (the
  // long-press edit/paste callout). Only `currentInputMode` (shell vs. normal)
  // is reactive, since that is the only draft-derived value the template shows.
  private draft = "";
  @state() private currentInputMode: InputMode = { kind: "normal" };
  @state() private completions: CompletionItem[] = [];
  @state() private selectedIndex = 0;
  @state() private attachments: readonly PendingAttachment[] = [];
  @state() private attachmentDelivery: PromptAttachmentDelivery = loadAttachmentDelivery();
  @state() private attachmentError: true | undefined = undefined;
  @state() private chipError: { kind: "retry" } | { kind: "failed"; error: string } | undefined = undefined;
  @state() private attachSourceOpen = false;
  private readonly attachPopup = new AnchoredPopupController(this, () => {
    if (!this.attachSourceOpen || !this.attachButton || !this.attachSourcePanel) return undefined;
    return {
      anchor: this.attachButton,
      panel: this.attachSourcePanel,
      onClose: () => { this.attachSourceOpen = false; },
      options: { minWidth: 210 },
    };
  });
  private attachmentSeq = 0;
  private requestVersion = 0;
  private fileCompletionTimer: ReturnType<typeof setTimeout> | undefined;
  private fileCompletionRequest: AbortController | undefined;
  private readonly fileCompletionCache = new Map<string, { files: FileSuggestion[]; expiresAt: number }>();
  private commandCompletionLookup: CommandCompletionLookup | undefined;
  private commandCompletionActive = false;
  private editor: EditorView | undefined;
  private editorDraftKey: string | undefined;
  private draftLifetime = Symbol();

  get pluginDraftLifetime(): symbol { return this.draftLifetime; }
  private syncingEditorDoc = false;
  private editorLabelsDirty = true;
  private readonly editorLabelsCompartment = new Compartment();
  private readonly editableCompartment = new Compartment();
  private readonly readOnlyCompartment = new Compartment();
  private readonly mobilePromptEnterMedia = typeof window !== "undefined" && "matchMedia" in window
    ? window.matchMedia(MOBILE_PROMPT_ENTER_MEDIA_QUERY) : undefined;
  private readonly handleShortcutMediaChange = (): void => { this.requestUpdate(); };
  private explicitShiftKeyActive = false;
  private focusWhenReady = false;
  private readonly modelControlMounts = new ComposerModelControls();
  private mountedModelControls: HTMLElement[] = [];

  protected override willUpdate(changed: PropertyValues<this>) {
    const conversationChanged = changed.has("sessionId") || changed.has("machineId");
    // Controls bind before CodeMirror mounts. Ordinary edits keep this identity.
    if (conversationChanged || changed.has("projectId") || changed.has("workspaceId")) this.draftLifetime = Symbol();
    this.mountedModelControls = this.modelControlMounts.update(this.modelControlTarget(), this.modelControls);
    if (this.busy || conversationChanged) this.attachSourceOpen = false;
    const cwdChanged = changed.has("cwd");
    const workspaceChanged = changed.has("machineId") || changed.has("projectId") || changed.has("workspaceId") || cwdChanged;
    if (conversationChanged || cwdChanged) this.commandCompletionLookup = undefined;
    if (workspaceChanged) this.fileCompletionCache.clear();
    if (conversationChanged
      || (this.commandCompletionActive && (cwdChanged || this.disabled))
      || (this.hasFileCompletions() && (workspaceChanged || this.disabled))) this.closeCompletions();
    if (!conversationChanged) return;
    const previousSessionId = changed.has("sessionId") ? changed.get("sessionId") : this.sessionId;
    const previousMachineId = changed.has("machineId") ? changed.get("machineId") : this.machineId;
    const previousKey = draftStorageKey(previousMachineId, previousSessionId);
    if (previousKey !== undefined) {
      saveDraft(previousKey, this.draft);
      saveStagedAttachments(previousKey, this.attachments);
    }
    const currentKey = draftStorageKey(this.machineId, this.sessionId);
    this.draft = currentKey !== undefined ? loadDraft(currentKey) : "";
    this.attachments = currentKey !== undefined ? loadStagedAttachments(currentKey) : [];
    this.attachmentError = undefined;
    this.chipError = undefined;
    this.currentInputMode = inputModeForDraft(this.draft);
  }

  protected override shouldUpdate(changed: PropertyValues<this>): boolean {
    // A skipped update never reaches updated(), which applies deferred focus.
    if (this.focusWhenReady) return true;
    // Status updates churn once per token during streaming and hand us a fresh
    // object reference each time. When nothing else changed, only re-render if a
    // status field the template actually displays differs, so streaming does not
    // disturb the editor DOM (and any in-progress touch gesture survives).
    if (!this.editorLabelsDirty && changed.has("status") && changed.size === 1) {
      return !sessionStatusRenderEqual(changed.get("status"), this.status);
    }
    return true;
  }

  override firstUpdated(): void {
    this.createEditor();
  }

  private get submitting(): boolean {
    return this.sending || pendingSubmissionKeys.has(this.composerKey());
  }

  private get busy(): boolean {
    return this.disabled || this.submitting;
  }

  override connectedCallback(): void {
    super.connectedCallback();
    mountedPromptEditors.add(this);
    this.mobilePromptEnterMedia?.addEventListener("change", this.handleShortcutMediaChange);
    this.requestUpdate();
  }

  protected override updated(changed: PropertyValues) {
    if (this.editorLabelsDirty) {
      this.editorLabelsDirty = false;
      this.editor?.dispatch({ effects: this.editorLabelsCompartment.reconfigure(this.editorLabels()) });
    }
    if (changed.has("disabled")) this.updateEditorDisabledState();
    if (changed.has("sessionId") || changed.has("machineId")) this.syncEditorDoc();
    this.editorDraftKey = this.editor === undefined ? undefined : draftStorageKey(this.machineId, this.sessionId);
    if (this.focusWhenReady && this.editor !== undefined) {
      this.focusWhenReady = false;
      if (!this.disabled) this.editor.focus();
    }
  }

  override disconnectedCallback(): void {
    mountedPromptEditors.delete(this);
    const key = draftStorageKey(this.machineId, this.sessionId);
    if (key !== undefined) saveStagedAttachments(key, this.attachments);
    this.modelControlMounts.clear();
    this.mobilePromptEnterMedia?.removeEventListener("change", this.handleShortcutMediaChange);
    this.attachSourceOpen = false;
    this.focusWhenReady = false;
    this.closeCompletions();
    this.commandCompletionLookup = undefined;
    this.fileCompletionCache.clear();
    this.editor?.destroy();
    this.editor = undefined;
    this.editorDraftKey = undefined;
    this.draftLifetime = Symbol();
    super.disconnectedCallback();
  }

  override render() {
    const shellInputMode = this.promptChips.length === 0 && this.currentInputMode.kind === "shell" ? this.currentInputMode : undefined;
    const shellMode = shellInputMode !== undefined;
    const queuesInput = this.canSteer || this.isCompacting;
    const keyboardSteers = this.defaultSendBehavior() === "steer";
    const busy = this.busy;
    const submitAction = queuesInput ? "queue" : "send";
    const shortcut = composerSendShortcut(this.shortcuts, this.mobilePromptEnterMedia);
    const hasSendShortcut = shortcut !== null && normalizeShortcut(shortcut).length === 1;
    const defaultAction = busy || !hasSendShortcut ? "none" : keyboardSteers ? "steer" : submitAction;
    const sourceMenu = shouldShowAttachSourceMenu();
    return html`
      <footer data-ui-context="composer" data-mode=${shellMode ? "shell" : "text"} data-busy=${this.submitting} data-disabled=${this.disabled} data-compacting=${this.isCompacting} data-default-action=${defaultAction} class=${shellMode ? "shell-mode" : ""} @paste=${(event: ClipboardEvent) => { void this.handlePaste(event); }} @dragover=${(event: DragEvent) => { this.handleDragOver(event); }} @drop=${(event: DragEvent) => { void this.handleDrop(event); }}>
        <div class="editor-wrap">
          <div class="editor-input">
            ${this.disabled ? null : html`<shortcut-hint action="core:prompt.focus" style="inset-inline-end: 48px"></shortcut-hint>`}
            <div class=${`markdown-editor${this.disabled ? " markdown-editor-disabled" : ""}`} aria-label=${messages.t("message")} aria-disabled=${this.disabled ? "true" : "false"}></div>
            ${this.chatNavigation === undefined ? null : html`<div class="editor-chat-navigation">${this.chatNavigation}</div>`}
            <input class="attachment-input" type="file" multiple hidden @change=${(event: Event) => { void this.handleFileInput(event); }} />
            <input class="attachment-image-input" type="file" multiple accept="image/*" hidden @change=${(event: Event) => { void this.handleFileInput(event); }} />
            <input class="attachment-camera-input" type="file" accept="image/*" capture="environment" hidden @change=${(event: Event) => { void this.handleFileInput(event); }} />
            <button type="button" class=${`editor-attach icon-button ui-button ui-button--icon${sourceMenu ? " ui-popup-trigger" : ""}`} data-composer-action="attach" ?disabled=${busy} title=${messages.t("attach")} aria-label=${messages.t("attach")} aria-controls=${sourceMenu ? "attach-source-panel" : nothing} aria-expanded=${sourceMenu ? String(this.attachSourceOpen) : nothing} @click=${() => { this.handleAttachClick(); }}>${renderAttachIcon()}</button>
            <div id="attach-source-panel" class="attach-source-panel ui-menu ui-popup-panel" data-ui-context="composer-attachment-sources" popover="auto" role="group" aria-label=${messages.t("source")}>
              <button type="button" class="ui-button ui-menu-item" data-composer-action="attach-photos" ?disabled=${busy} title=${messages.t("photosTitle")} @click=${() => { this.openAttachmentPicker(this.attachmentImageInput); }}><span class="attach-source-icon" aria-hidden="true">${renderPhotosIcon()}</span><span class="attach-source-label">${messages.t("photos")}</span></button>
              <button type="button" class="ui-button ui-menu-item" data-composer-action="attach-camera" ?disabled=${busy} title=${messages.t("cameraTitle")} @click=${() => { this.openAttachmentPicker(this.attachmentCameraInput); }}><span class="attach-source-icon" aria-hidden="true">${renderCameraIcon()}</span><span class="attach-source-label">${messages.t("camera")}</span></button>
              <button type="button" class="ui-button ui-menu-item" data-composer-action="attach-files" ?disabled=${busy} title=${messages.t("filesTitle")} @click=${() => { this.openAttachmentPicker(this.attachmentInput); }}><span class="attach-source-icon" aria-hidden="true">${renderAttachIcon()}</span><span class="attach-source-label">${messages.t("files")}</span></button>
            </div>
            ${shellMode ? html`<div class="mode-hint">${messages.t("shell", { excluded: shellInputMode.excludeFromContext ? "yes" : "no" })}</div>` : null}
            ${this.isCompacting && !shellMode ? html`<div class="mode-hint">${messages.t("compacting")}</div>` : null}
          </div>
          ${this.renderPromptChips()}
          ${this.renderAttachments()}
          <autocomplete-menu .onClose=${() => { this.closeCompletions(); }} .items=${this.completions} .selectedIndex=${this.selectedIndex} .onPick=${(item: CompletionItem) => { this.pick(item); }}></autocomplete-menu>
        </div>
        <div class="actions ui-toolbar ui-toolbar--primary ui-toolbar--borderless ui-composer-toolbar">
          ${this.renderCompactStatus()}
          <div class="ui-toolbar-group ui-composer-actions">
            <button class="ui-button ui-button--icon icon-button send-button ${defaultAction === submitAction ? "default-send-action" : ""}" data-composer-action=${submitAction} data-default=${defaultAction === submitAction} ?disabled=${busy} title=${messages.t(queuesInput ? "queueTitle" : "send")} aria-label=${messages.t(queuesInput ? "queue" : "send")} @click=${() => { this.send("followUp"); }}>${queuesInput ? renderQueueIcon() : renderSendIcon()}</button>
            ${this.canSteer && !this.isCompacting ? html`<button class="ui-button ui-button--icon icon-button steer-button ${defaultAction === "steer" ? "default-send-action" : ""}" data-composer-action="steer" data-default=${defaultAction === "steer"} ?disabled=${busy} title=${messages.t("steerTitle")} aria-label=${messages.t("steer")} @click=${() => { this.send("steer"); }}>${renderSteerIcon()}</button>` : null}
            <button class="ui-button ui-button--icon icon-button stop-button" data-composer-action="stop" ?disabled=${this.disabled || !this.canStop} title=${messages.t(this.canStop ? "stopTitle" : "idle")} aria-label=${messages.t("stop")} @click=${() => this.onStop?.()}>${renderStopIcon()}<shortcut-hint action="core:session.stop"></shortcut-hint></button>
          </div>
        </div>
      </footer>
    `;
  }

  /**
   * Focus the input now, or after the editor mounts and any pending update
   * applies its editable state. Browsers cannot focus non-editable content.
   */
  focusInput() {
    if (this.editor === undefined || this.isUpdatePending) this.focusWhenReady = true;
    else this.editor.focus();
  }

  replaceText(text: string, options?: { reloadAttachments?: boolean }): void {
    this.draft = text;
    const key = draftStorageKey(this.machineId, this.sessionId);
    if (key !== undefined) {
      saveDraft(key, text);
      if (options?.reloadAttachments === true) this.attachments = loadStagedAttachments(key);
    }

    const editor = this.editor;
    if (editor !== undefined) {
      const current = editor.state.doc.toString();
      editor.dispatch({
        ...(current === text ? {} : { changes: { from: 0, to: current.length, insert: text } }),
        selection: EditorSelection.cursor(text.length),
      });
    }

    // Invalidate completion requests started for either the previous document or
    // the replacement dispatch, then return the editor to a clean completion state.
    this.closeCompletions();
    this.currentInputMode = inputModeForDraft(text);
  }

  /** Get the underlying CM6 EditorView, or undefined if not yet mounted. */
  get view(): EditorView | undefined {
    return this.editor;
  }

  /** Don't serve the previous document while Lit is applying a new editor target. */
  viewForPluginConversation(target: PluginConversationTarget): EditorView | undefined {
    if (!this.isConnected || this.disabled || this.machineId !== target.machineId || this.projectId !== target.projectId
      || this.workspaceId !== target.workspaceId || this.sessionId !== target.sessionId
      || this.editorDraftKey !== draftStorageKey(target.machineId, target.sessionId)) return undefined;
    return this.editor?.state.readOnly === false ? this.editor : undefined;
  }

  private modelControlTarget(): ComposerModelControlTarget | undefined {
    const { sessionId, machineId, projectId, workspaceId, status } = this;
    const model = status?.model;
    if (!this.isConnected || this.disabled || sessionId === undefined || isCreatingSessionId(sessionId)
      || projectId === undefined || workspaceId === undefined || status?.sessionId !== sessionId
      || model?.provider === undefined || model.id === undefined) return undefined;
    return { machineId, projectId, workspaceId, sessionId, model: { provider: model.provider, id: model.id } };
  }

  private renderCompactStatus() {
    const status = this.status;
    if (status === undefined) return null;
    const model = status.model?.id ?? messages.t("noModel");
    const provider = status.model?.provider ?? "";
    const modelName = provider === "" ? model : `${provider}/${model}`;
    return html`
      <div class="compact-status" aria-label=${messages.t("status")}>
        <div class="ui-toolbar-group ui-toolbar-group--bounded ui-composer-settings">
          <button class="ui-button select-model" data-composer-action="model" aria-label=${modelName} title=${`${messages.t("selectModel")}: ${modelName}`} @click=${() => this.onSelectModel?.()}><bdi dir="ltr">${provider === "" ? nothing : html`<span class="model-provider">${provider}<span class="model-separator">/</span></span>`}<span class="model-id"><bdi dir="ltr">${model}</bdi></span></bdi></button>
          <button class="ui-button ui-button--icon select-thinking icon-button" data-composer-action="thinking" title=${messages.t("thinking", { level: thinkingLevelLabel(status.thinkingLevel) })} aria-label=${messages.t("thinking", { level: thinkingLevelLabel(status.thinkingLevel) })} @click=${() => this.onSelectThinking?.()}>${renderThinkingGauge(thinkingGauge(status.thinkingLevel, this.availableThinkingLevels))}</button>
          ${this.mountedModelControls.length === 0 ? nothing : html`
            <div class="ui-toolbar-group composer-model-controls">${this.mountedModelControls}</div>
          `}
        </div>
      </div>
    `;
  }

  private renderPromptChips() {
    if (this.promptChips.length === 0 && this.chipError === undefined) return null;
    return html`
      <div class="prompt-chips" aria-label=${messages.t("context")}>
        ${this.promptChips.map((chip) => html`
          <div class="prompt-chip" title=${chip.text}>
            <span dir="auto">${chip.label}</span>
            <button type="button" class="ui-button ui-button--compact ui-button--icon" aria-label=${messages.t("remove", { name: chip.label })} ?disabled=${this.disabled} @click=${() => this.onRemoveChip?.(chip)}>×</button>
          </div>
        `)}
        ${this.chipError === undefined ? null : html`<div class="chip-error" role="alert">${this.chipError.kind === "retry" ? messages.t("retry") : messages.t("submitFailed", { error: this.chipError.error })}</div>`}
      </div>
    `;
  }

  private renderAttachments() {
    if (this.attachments.length === 0 && this.attachmentError === undefined) return null;
    const canUseInlineDelivery = promptAttachmentsCanUseInlineDelivery(this.attachments);
    const delivery = this.effectiveAttachmentDelivery();
    return html`
      <div class="attachments" aria-label=${messages.t("attachments")}>
        ${this.attachments.map((attachment) => html`
          <div class=${`attachment-chip ${isInlinePromptAttachment(attachment) ? "attachment-chip-image" : "attachment-chip-file"}`} title=${attachment.name}>
            ${this.renderAttachmentPreview(attachment)}
            <button type="button" class="ui-button ui-button--compact ui-button--icon attachment-remove" title=${messages.t("removeAttachment")} aria-label=${messages.t("remove", { name: attachment.name })} @click=${() => { this.removeAttachment(attachment.id); }}>×</button>
          </div>
        `)}
        ${this.attachments.length > 0 ? html`
          <label class="attachment-delivery" title=${messages.t(canUseInlineDelivery ? "deliveryTitle" : "filesDeliveryTitle")}>
            <select class="ui-select" aria-label=${messages.t("delivery")} .value=${delivery} @change=${(event: Event) => { this.changeDelivery(event); }}>
              <option value="inline" ?disabled=${!canUseInlineDelivery}>${messages.t("inline", { available: canUseInlineDelivery ? "yes" : "no" })}</option>
              <option value="folder">${attachmentFolderDeliveryLabel(this.attachmentsFolder)}</option>
            </select>
          </label>
        ` : null}
        ${this.attachmentError !== undefined ? html`<div class="attachment-error">${messages.t("readFailed")}</div>` : null}
      </div>
    `;
  }

  private renderAttachmentPreview(attachment: PendingAttachment) {
    if (isInlinePromptAttachment(attachment)) {
      return html`<img src=${`data:${attachment.mimeType};base64,${attachment.data}`} alt=${attachment.name} />`;
    }
    return html`
      <div class="attachment-file-preview" aria-hidden="true">${fileExtensionLabel(attachment.name)}</div>
      <span class="attachment-file-name" dir="auto">${attachment.name}</span>
    `;
  }

  private changeDelivery(event: Event) {
    if (!(event.target instanceof HTMLSelectElement)) return;
    const requested = event.target.value === "folder" ? "folder" : "inline";
    if (requested === "inline" && !promptAttachmentsCanUseInlineDelivery(this.attachments)) {
      event.target.value = "folder";
      return;
    }
    this.attachmentDelivery = requested;
    saveAttachmentDelivery(this.attachmentDelivery);
  }

  private removeAttachment(id: string) {
    this.attachments = this.attachments.filter((attachment) => attachment.id !== id);
    const key = draftStorageKey(this.machineId, this.sessionId);
    if (key !== undefined) saveStagedAttachments(key, this.attachments);
  }

  private async handlePaste(event: ClipboardEvent) {
    const files = filesFromDataTransfer(event.clipboardData);
    if (files.length === 0) return;
    event.preventDefault();
    await this.addAttachmentFiles(files);
  }

  private handleDragOver(event: DragEvent) {
    if (event.dataTransfer === null) return;
    if (dataTransferHasFiles(event.dataTransfer)) event.preventDefault();
  }

  private async handleDrop(event: DragEvent) {
    const files = filesFromDataTransfer(event.dataTransfer);
    if (files.length === 0) return;
    event.preventDefault();
    await this.addAttachmentFiles(files);
  }

  private handleAttachClick(): void {
    if (this.busy) return;
    if (shouldShowAttachSourceMenu()) {
      this.attachSourceOpen = !this.attachSourceOpen;
      return;
    }
    this.attachmentInput?.click();
  }

  private openAttachmentPicker(input: HTMLInputElement | undefined): void {
    if (this.busy) return;
    this.attachPopup.close();
    this.attachButton?.focus();
    input?.click();
  }

  private async handleFileInput(event: Event) {
    if (!(event.target instanceof HTMLInputElement) || event.target.files === null) return;
    const files = Array.from(event.target.files);
    event.target.value = "";
    await this.addAttachmentFiles(files);
  }

  private async addAttachmentFiles(files: File[]) {
    const originComposerKey = this.composerKey();
    const originStorageKey = draftStorageKey(this.machineId, this.sessionId);
    this.attachmentError = undefined;
    const { attachments, error } = await capturePromptAttachments(files, readFileAsBase64);
    if (attachments.length > 0) {
      const captured = attachments.map((attachment) => ({ id: `attachment-${String(++this.attachmentSeq)}`, ...attachment }));
      if (this.composerKey() === originComposerKey) {
        this.attachments = [...this.attachments, ...captured];
        if (originStorageKey !== undefined) saveStagedAttachments(originStorageKey, this.attachments);
      } else if (originStorageKey !== undefined) {
        saveStagedAttachments(originStorageKey, [...loadStagedAttachments(originStorageKey), ...captured]);
      }
    }
    if (error !== undefined && this.composerKey() === originComposerKey) this.attachmentError = true;
  }

  private currentAttachments(): PromptAttachment[] {
    return this.attachments.map((attachment) => pendingToPromptAttachment(attachment));
  }

  private effectiveAttachmentDelivery(): PromptAttachmentDelivery {
    return effectivePromptAttachmentDelivery(this.attachmentDelivery, this.attachments);
  }

  private createEditor() {
    if (!this.editorHost || this.editor !== undefined) return;
    this.editor = new EditorView({
      parent: this.editorHost,
      state: EditorState.create({
        doc: this.draft,
        extensions: [
          history(),
          markdown(),
          indentOnInput(),
          indentUnit.of("  "),
          syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
          EditorView.lineWrapping,
          drawSelection(),
          EditorView.contentAttributes.of((view) => inputAssistanceContentAttributes(view.state.sliceDoc(0, view.state.selection.main.head))),
          EditorView.contentAttributes.of((view) => emptyDocumentContentAttributes(view.state)),
          EditorView.domEventHandlers({
            keyup: (event) => this.handleEditorKeyUp(event),
            blur: () => {
              if (this.commandCompletionActive || this.hasFileCompletions()) this.closeCompletions();
              return this.resetEditorModifierState();
            },
          }),
          this.editorLabelsCompartment.of(this.editorLabels()),
          promptArgumentHintExtension,
          this.editableCompartment.of(EditorView.editable.of(!this.disabled)),
          this.readOnlyCompartment.of(EditorState.readOnly.of(this.disabled)),
          EditorView.updateListener.of((update) => {
            if (update.docChanged && !this.syncingEditorDoc) this.updateDraft(update.state.doc.toString());
            else if (!update.startState.selection.eq(update.state.selection) && this.hasFileCompletions()) this.closeCompletions();
          }),
          keymap.of([
            { any: (view, event) => this.handleEditorKeyDown(event, view) },
            { key: "ArrowDown", run: () => this.moveCompletion(1) },
            { key: "ArrowUp", run: () => this.moveCompletion(-1) },
            { key: "Tab", run: (view) => this.handleEditorTab(view) },
            { key: "Shift-Tab", run: (view) => indentWithTab.shift?.(view) ?? false },
            { key: "Backspace", run: (view) => deleteMarkupBackward(view) },
            ...historyKeymap,
            ...defaultKeymap,
          ]),
        ],
      }),
    });
  }

  private editorLabels() {
    const hint = messages.t("placeholder");
    return EditorView.contentAttributes.of({ "aria-placeholder": hint, "data-placeholder": hint, "aria-label": messages.t("message") });
  }

  private syncEditorDoc() {
    const editor = this.editor;
    if (!editor) return;
    const current = editor.state.doc.toString();
    if (current === this.draft) return;
    this.syncingEditorDoc = true;
    try {
      editor.dispatch({
        changes: { from: 0, to: current.length, insert: this.draft },
        selection: EditorSelection.cursor(this.draft.length),
      });
    } finally {
      this.syncingEditorDoc = false;
    }
  }

  private updateEditorDisabledState() {
    this.editor?.dispatch({
      effects: [
        this.editableCompartment.reconfigure(EditorView.editable.of(!this.disabled)),
        this.readOnlyCompartment.reconfigure(EditorState.readOnly.of(this.disabled)),
      ],
    });
  }

  private updateDraft(value: string) {
    this.draft = value;
    const key = draftStorageKey(this.machineId, this.sessionId);
    if (key !== undefined) saveDraft(key, this.draft);
    const nextInputMode = inputModeForDraft(this.draft);
    if (!inputModesEqual(nextInputMode, this.currentInputMode)) this.currentInputMode = nextInputMode;
    void this.refreshCompletions();
  }

  private async refreshCompletions(immediateFileLookup = false) {
    this.cancelFileCompletionLookup();
    const trigger = this.currentTrigger();
    const version = ++this.requestVersion;
    this.selectedIndex = 0;
    if (trigger?.kind === "command" && !this.disabled && this.sessionId !== undefined && this.sessionId !== "" && this.cwd !== undefined && this.cwd !== "") {
      await this.refreshCommandCompletions(trigger, { id: this.sessionId, cwd: this.cwd }, this.machineId);
      return;
    }
    this.commandCompletionActive = false;
    if (this.completions.length > 0 && (trigger?.kind !== "model" || this.completions[0]?.kind !== "model")) this.completions = [];
    if (trigger === undefined) return;
    if (trigger.kind === "file" && !this.disabled && this.projectId !== undefined && this.workspaceId !== undefined) {
      const options = { scope: trigger.fileScope, machineId: this.machineId, projectId: this.projectId, workspaceId: this.workspaceId };
      const cacheKey = JSON.stringify([options.machineId, options.projectId, options.workspaceId, this.cwd, options.scope, trigger.query]);
      const cached = this.fileCompletionCache.get(cacheKey);
      if (cached !== undefined && Date.now() < cached.expiresAt) {
        this.showFileCompletions(trigger, cached.files);
        return;
      }
      const lookup = () => this.loadFileCompletions(trigger, options, cacheKey);
      if (immediateFileLookup) await lookup();
      else this.fileCompletionTimer = setTimeout(() => { void lookup(); }, FILE_COMPLETION_DEBOUNCE_MS);
    } else if (trigger.kind === "model" && this.sessionId !== undefined && this.sessionId !== "" && this.cwd !== undefined && this.cwd !== "") {
      const models = await api.models({ id: this.sessionId, cwd: this.cwd }, this.machineId).then((response) => response.models).catch(emptySessionModels);
      if (version !== this.requestVersion) return;
      this.completions = modelCompletionChoices(models, trigger.query).map((choice) => ({
        kind: "model",
        replaceFrom: trigger.from,
        replaceTo: trigger.to,
        ...choice,
      }));
    }
  }

  private async loadFileCompletions(trigger: FileCompletionTrigger, options: Parameters<typeof api.files>[1], cacheKey: string) {
    this.fileCompletionTimer = undefined;
    const controller = new AbortController();
    this.fileCompletionRequest = controller;
    const files = await api.files(trigger.query, options, { signal: controller.signal }).catch(() => undefined);
    if (controller.signal.aborted) return;
    this.fileCompletionRequest = undefined;
    if (files === undefined) return;

    const visibleFiles = files.slice(0, 12);
    this.fileCompletionCache.delete(cacheKey);
    this.fileCompletionCache.set(cacheKey, { files: visibleFiles, expiresAt: Date.now() + FILE_COMPLETION_CACHE_MS });
    if (this.fileCompletionCache.size > MAX_FILE_COMPLETION_CACHE_ENTRIES) {
      const oldest = this.fileCompletionCache.keys().next();
      if (oldest.done !== true) this.fileCompletionCache.delete(oldest.value);
    }
    this.showFileCompletions(trigger, visibleFiles);
  }

  private showFileCompletions(trigger: FileCompletionTrigger, files: FileSuggestion[]) {
    this.completions = files.map((file) => {
      const insertText = fileCompletionInsertText(file.path, trigger.quoted === true, file.path.endsWith("/") ? trigger.allPrefix : undefined);
      return {
        kind: "file",
        replaceFrom: trigger.from,
        replaceTo: trigger.to,
        insertText,
        detail: file.kind,
        ...(file.path.endsWith("/") && insertText.endsWith("\"") ? { cursorOffset: insertText.length - 1 } : {}),
      };
    });
  }

  private hasFileCompletions(): boolean {
    return this.fileCompletionTimer !== undefined || this.fileCompletionRequest !== undefined || this.completions[0]?.kind === "file";
  }

  private cancelFileCompletionLookup(): void {
    clearTimeout(this.fileCompletionTimer);
    this.fileCompletionTimer = undefined;
    this.fileCompletionRequest?.abort();
    this.fileCompletionRequest = undefined;
  }

  private async refreshCommandCompletions(trigger: Extract<PromptCompletionTrigger, { kind: "command" }>, session: SessionRef, machineId: string) {
    const cached = this.commandCompletionLookup?.result;
    // Check freshness when a search starts, not while the user is typing.
    if (!this.commandCompletionActive && cached !== undefined && Date.now() >= cached.expiresAt) {
      this.commandCompletionLookup = undefined;
    }
    this.commandCompletionActive = true;
    const existing = this.commandCompletionLookup;
    if (existing?.result !== undefined) {
      this.showCommandCompletions(trigger, existing.result.commands);
      return;
    }
    if (this.completions.length > 0) this.completions = [];
    if (existing !== undefined) return; // Share the in-flight list request.

    const lookup: CommandCompletionLookup = {};
    this.commandCompletionLookup = lookup;
    await this.loadCommandCompletions(lookup, session, machineId);
  }

  private async loadCommandCompletions(lookup: CommandCompletionLookup, session: SessionRef, machineId: string) {
    const commands = await api.commands(session, machineId).catch(() => undefined);
    if (lookup !== this.commandCompletionLookup) return;
    lookup.result = {
      commands: commands ?? [],
      // A failure retries on the next search; a successful empty list is cached.
      expiresAt: Date.now() + (commands === undefined ? 0 : COMMAND_COMPLETION_CACHE_MS),
    };
    if (!this.commandCompletionActive) return;
    const latest = this.currentTrigger();
    if (latest?.kind === "command") this.showCommandCompletions(latest, lookup.result.commands);
  }

  private showCommandCompletions(trigger: Extract<PromptCompletionTrigger, { kind: "command" }>, commands: SlashCommand[]) {
    const query = trigger.query.toLowerCase();
    this.completions = commands
      .filter((command) => command.name.toLowerCase().includes(query))
      .map((command) => ({
        kind: "command",
        replaceFrom: trigger.from,
        replaceTo: trigger.to,
        insertText: `/${command.name}`,
        detail: command.source,
        ...(command.description === undefined ? {} : { description: command.description }),
        ...(command.argumentHint === undefined ? {} : { argumentHint: command.argumentHint }),
      }));
  }

  private currentTrigger(): PromptCompletionTrigger | undefined {
    return detectPromptCompletionTrigger(this.draft, this.editor?.state.selection.main.head ?? this.draft.length);
  }

  private moveCompletion(delta: number): boolean {
    if (!this.completions.length) return false;
    this.selectedIndex = (this.selectedIndex + delta + this.completions.length) % this.completions.length;
    return true;
  }

  private closeCompletions(): boolean {
    const handled = this.hasFileCompletions() || this.completions.length > 0 || (this.commandCompletionActive && this.commandCompletionLookup?.result === undefined);
    this.cancelFileCompletionLookup();
    this.commandCompletionActive = false;
    this.requestVersion += 1;
    if (this.completions.length > 0) this.completions = [];
    this.selectedIndex = 0;
    return handled;
  }

  /** The capture-phase app dispatcher must leave composer-owned keys to CodeMirror. */
  ownsKeyboardEvent(event: KeyboardEvent): boolean {
    if (this.editor === undefined || !event.composedPath().includes(this.editor.contentDOM)) return false;
    // Keep Enter/newline handling and IME composition inside the editor, too.
    return event.isComposing || this.editor.composing
      || isPlainEscape(event)
      || (event.key === "Enter" && !event.ctrlKey && !event.metaKey && !event.altKey)
      || this.matchesSendShortcut(event);
  }

  private matchesSendShortcut(event: KeyboardEvent): boolean {
    const shiftKey = event.key === "Enter"
      ? shouldUsePromptEnterShiftShortcut(event.shiftKey, this.explicitShiftKeyActive, this.mobilePromptEnterMedia)
      : event.shiftKey;
    return matchesComposerSend({ key: event.key, ctrlKey: event.ctrlKey, metaKey: event.metaKey, altKey: event.altKey, shiftKey, isComposing: event.isComposing, target: event.target }, composerSendShortcut(this.shortcuts, this.mobilePromptEnterMedia));
  }

  private handleEditorKeyDown(event: KeyboardEvent, view: EditorView): boolean {
    if (event.key === "Shift") {
      this.explicitShiftKeyActive = true;
      return false;
    }
    if (event.defaultPrevented || event.isComposing || view.composing) return false;
    if (isPlainEscape(event)) {
      if (this.closeCompletions() || event.repeat) return true;
      if (this.onFocusSessions === undefined) return false;
      this.onFocusSessions();
      return true;
    }
    const send = this.matchesSendShortcut(event);
    const plainEnter = event.key === "Enter" && !event.ctrlKey && !event.metaKey && !event.altKey
      && !shouldUsePromptEnterShiftShortcut(event.shiftKey, this.explicitShiftKeyActive, this.mobilePromptEnterMedia);
    this.explicitShiftKeyActive = false;
    if (plainEnter && this.completions.length) {
      const completion = this.completions[this.selectedIndex];
      if (completion !== undefined) this.pick(completion);
      return true;
    }
    if (send) {
      this.send(this.defaultSendBehavior());
      return true;
    }
    if (event.key === "Enter" && !event.ctrlKey && !event.metaKey && !event.altKey) {
      return insertNewlineContinueMarkup(view) || insertNewlineAndIndent(view);
    }
    return false;
  }

  private handleEditorKeyUp(event: KeyboardEvent): boolean {
    if (event.key === "Shift") this.explicitShiftKeyActive = false;
    return false;
  }

  private resetEditorModifierState(): boolean {
    this.explicitShiftKeyActive = false;
    return false;
  }

  private handleEditorTab(view: EditorView): boolean {
    if (this.completions.length) {
      const completion = this.completions[this.selectedIndex];
      if (completion !== undefined) this.pick(completion);
      return true;
    }
    const trigger = this.currentTrigger();
    if (trigger?.kind === "file" && !this.disabled) {
      if (this.fileCompletionRequest === undefined) void this.refreshCompletions(true);
      return true;
    }
    return indentWithTab.run?.(view) ?? false;
  }

  private pick(item: CompletionItem) {
    const editor = this.editor;
    if (!editor) return;
    const suffix = item.kind === "file" && (item.insertText.endsWith("/") || item.cursorOffset !== undefined) ? "" : " ";
    const cursor = item.replaceFrom + (item.cursorOffset ?? item.insertText.length) + suffix.length;
    const replaceTo = item.insertText.endsWith("\"") && this.draft.slice(item.replaceTo).startsWith("\"") ? item.replaceTo + 1 : item.replaceTo;
    // Dispatch can synchronously show cached suggestions for a picked directory.
    this.completions = [];
    editor.dispatch({
      changes: { from: item.replaceFrom, to: replaceTo, insert: `${item.insertText}${suffix}` },
      selection: EditorSelection.cursor(cursor),
      scrollIntoView: true,
      ...(item.argumentHint === undefined || item.argumentHint === "" ? {} : { effects: setPromptArgumentHint.of({ pos: cursor, text: item.argumentHint }) }),
    });
  }

  private defaultSendBehavior(): "steer" | "followUp" | undefined {
    if (this.isCompacting) return "followUp";
    return this.canSteer ? this.defaultStreamingBehavior : undefined;
  }

  private send(streamingBehavior?: "steer" | "followUp") {
    const key = this.composerKey();
    if (this.disabled || this.sending || pendingSubmissionKeys.has(key)) return;
    const text = this.draft.trim();
    const pending = this.attachments;
    const chips = this.promptChips;
    if (text === "" && pending.length === 0 && chips.length === 0) return;
    const onSend = this.onSend;
    if (onSend === undefined) return;
    const behavior = this.canSteer || this.isCompacting ? streamingBehavior : undefined;
    const attachments = pending.length > 0 ? this.currentAttachments() : undefined;
    const delivery = this.effectiveAttachmentDelivery();
    // Folder delivery sends the displayed workspace-effective folder explicitly
    // (the uploads pattern): the save lands exactly where the label pointed,
    // independent of how the session cwd would resolve its own project config.
    const folder = attachments !== undefined && delivery === "folder" ? this.attachmentsFolder : undefined;
    const draft = this.draft;
    const storageKey = draftStorageKey(this.machineId, this.sessionId);
    const hasChips = chips.length > 0;
    if (hasChips) this.chipError = undefined;
    const attachmentDelivery = attachments === undefined ? undefined : delivery;
    let result: boolean | Promise<boolean>;
    try {
      result = hasChips
        ? onSend(text, behavior, attachments, attachmentDelivery, folder, chips)
        : onSend(text, behavior, attachments, attachmentDelivery, folder);
    } catch (error) {
      if (hasChips && key === this.composerKey()) this.chipError = { kind: "failed", error: String(error) };
      return;
    }
    if (typeof result === "boolean") {
      this.applySendOutcome(key, storageKey, draft, pending, hasChips, result);
      return;
    }
    void this.awaitSend(key, storageKey, draft, pending, hasChips, result);
  }

  private composerKey(): string {
    return machineSessionKey(this.machineId, this.sessionId ?? "");
  }

  private setKeySending(key: string, sending: boolean): void {
    if (sending) {
      if (pendingSubmissionKeys.has(key)) return;
      pendingSubmissionKeys.add(key);
    } else {
      if (!pendingSubmissionKeys.has(key)) return;
      pendingSubmissionKeys.delete(key);
    }
    for (const editor of mountedPromptEditors) {
      if (editor.composerKey() === key) editor.requestUpdate();
    }
  }

  private async awaitSend(key: string, storageKey: string | undefined, draft: string, pending: readonly PendingAttachment[], hasChips: boolean, pendingResult: Promise<boolean>): Promise<void> {
    this.setKeySending(key, true);
    try {
      const accepted = await pendingResult;
      this.applySendOutcome(key, storageKey, draft, pending, hasChips, accepted);
    } catch (error) {
      if (hasChips && key === this.composerKey() && this.isConnected) this.chipError = { kind: "failed", error: String(error) };
    } finally {
      this.setKeySending(key, false);
    }
  }

  private applySendOutcome(key: string, storageKey: string | undefined, draft: string, pending: readonly PendingAttachment[], hasChips: boolean, accepted: boolean): void {
    if (accepted) {
      let reconciled = false;
      for (const editor of mountedPromptEditors) {
        if (editor.composerKey() !== key) continue;
        reconciled = true;
        // Do not erase edits made during delivery, or the next conversation.
        if (editor.draft === draft && samePendingAttachments(editor.attachments, pending)) editor.resetComposer(draft);
      }
      if (!reconciled && storageKey !== undefined) {
        if (loadDraft(storageKey) === draft && samePendingAttachments(loadStagedAttachments(storageKey), pending)) {
          clearDraft(storageKey);
          clearStagedAttachments(storageKey);
        }
      }
      return;
    }
    if (hasChips && key === this.composerKey() && this.isConnected) this.chipError = { kind: "retry" };
  }

  private resetComposer(expectedStoredDraft?: string) {
    const key = draftStorageKey(this.machineId, this.sessionId);
    let nextDraft = "";
    if (key !== undefined) {
      const storedDraft = expectedStoredDraft === undefined ? undefined : loadDraft(key);
      if (storedDraft === undefined || storedDraft === expectedStoredDraft || storedDraft === "") {
        clearDraft(key);
      } else {
        // Another tab saved a newer draft while this send was in flight; adopt
        // it so a subsequent session switch cannot overwrite it with "".
        nextDraft = storedDraft;
      }
      clearStagedAttachments(key);
    }
    this.draft = nextDraft;
    this.currentInputMode = inputModeForDraft(nextDraft);
    this.closeCompletions();
    this.attachments = [];
    this.attachmentError = undefined;
    // `draft` is not reactive, so the updated text will not flow to CodeMirror
    // via `updated()`; push it to the editor document explicitly.
    this.syncEditorDoc();
  }

  static override styles = promptEditorStyles;
}

// The status fields used here identify the session, model and thinking level.
// Everything else the editor
// cares about (canSteer/canStop/isCompacting/sending) is passed as a separate
// property that Lit already diffs by value. Comparing just these fields lets us
// ignore the per-token status churn that does not change anything on screen.
function sessionStatusRenderEqual(a: SessionStatus | undefined, b: SessionStatus | undefined): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  return a.sessionId === b.sessionId
    && a.model?.id === b.model?.id
    && a.model?.provider === b.model?.provider
    && a.thinkingLevel === b.thinkingLevel;
}

function draftStorageKey(machineId: unknown, sessionId: unknown): string | undefined {
  if (typeof machineId !== "string" || machineId === "") return undefined;
  if (typeof sessionId !== "string" || sessionId === "") return undefined;
  return machineSessionKey(machineId, sessionId);
}

function samePendingAttachments(a: readonly PendingAttachment[], b: readonly PendingAttachment[]): boolean {
  return a === b || (a.length === 0 && b.length === 0);
}

function emptySessionModels(): SessionModel[] {
  return [];
}

function filesFromDataTransfer(data: DataTransfer | null): File[] {
  if (data === null) return [];
  return Array.from(data.files);
}

function dataTransferHasFiles(data: DataTransfer): boolean {
  const items = Array.from(data.items);
  if (items.length > 0) return items.some((item) => item.kind === "file");
  return Array.from(data.types).includes("Files");
}

function pendingToPromptAttachment(attachment: PendingAttachment): PromptAttachment {
  if (attachment.kind === "image") {
    return { kind: "image", mimeType: attachment.mimeType, data: attachment.data, name: attachment.name };
  }
  return { kind: "file", mimeType: attachment.mimeType, data: attachment.data, name: attachment.name };
}

export function attachmentFolderDeliveryLabel(folder: string): string {
  return messages.t("folder", { folder });
}

function fileExtensionLabel(name: string): string {
  const trimmed = name.trim();
  const dotIndex = trimmed.lastIndexOf(".");
  if (dotIndex >= 0 && dotIndex < trimmed.length - 1) return trimmed.slice(dotIndex + 1, dotIndex + 5).toUpperCase();
  return messages.t("file");
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => { reject(reader.error ?? new Error("Failed to read file")); };
    reader.onload = () => {
      const result = reader.result;
      if (typeof result !== "string") { reject(new Error("Unexpected file reader result")); return; }
      const commaIndex = result.indexOf(",");
      resolve(commaIndex === -1 ? result : result.slice(commaIndex + 1));
    };
    reader.readAsDataURL(file);
  });
}

const proseInputAssistanceAttributes: Record<string, string> = {
  spellcheck: "true",
  autocorrect: "on",
  autocapitalize: "sentences",
  writingsuggestions: "true",
  dir: "auto",
};

const codeLikeInputAssistanceAttributes: Record<string, string> = {
  spellcheck: "false",
  autocorrect: "off",
  autocapitalize: "off",
  writingsuggestions: "false",
  dir: "auto",
};

function inputAssistanceContentAttributes(draftBeforeCursor: string): Record<string, string> {
  // CodeMirror is optimized for code and disables these by default, but the chat prompt is usually prose.
  return inputModeForDraft(draftBeforeCursor).kind === "normal" ? proseInputAssistanceAttributes : codeLikeInputAssistanceAttributes;
}


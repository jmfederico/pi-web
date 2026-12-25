import type { StylesheetIntegrationCapabilityV1, WorkspacePanelContextV6 } from "@jmfederico/pi-web/plugin-api";
import { relayText, relayValue, type RelaysContent } from "./relaysLocalization.js";
import { isMarkdownDocumentPath, renderRelayDocumentHtml } from "./markdownDocument.js";
import { isRelayPacketPath } from "./relayIdentity.js";
import {
  ancestorDirectoryPaths,
  collectDirectoryPaths,
  defaultRelayDocument,
  flattenRelayTree,
  listRelayDocumentTree,
  listWorkspaceRelays,
  readRelayDocument,
  RELAYS_ROOT,
  type RelayDirectoryNode,
  type RelayDocumentContent,
  type RelayDocumentsListing,
  type RelayFileNode,
  type RelaysListing,
  type RelayTreeNode,
} from "./relayDiscovery.js";

export const relaysPanelTagName = "pi-web-relays-panel";
export const RELAY_SELECTION_QUERY_KEY = "relay";

export function defineRelaysPanelElement(): void {
  if (!customElements.get(relaysPanelTagName)) customElements.define(relaysPanelTagName, PiWebRelaysPanel);
}

/** Exact packet selection; the document is restored when it still exists. */
interface RelaySelection {
  relayPath?: string | undefined;
  documentPath?: string | undefined;
}

/**
 * Read-only relay browser: relay picker (auto-opens a single relay), one tab
 * per relay document, and a document viewer rendering markdown documents as
 * sanitized HTML and everything else as preformatted text. Documents in
 * subfolders appear as folder chips that expand inline into the tab strip
 * (accordion: expanding one folder collapses its siblings at the same level);
 * an expanded folder wraps its chip and children in a group so nested tabs
 * stay visually contained. Collapsing a folder keeps the selected document
 * open and highlights the folder instead. All async loads flow through
 * scanToken so stale responses for a previous workspace or selection never
 * overwrite newer state.
 *
 * Rendering is region-scoped: the toolbar, tab strip, and viewer are
 * persistent elements built once, and each async stage re-renders only its
 * own region. Clicking a tab never rebuilds the strip — it toggles the
 * active marker in place and re-renders the viewer — so the strip's
 * horizontal scroll position and keyboard focus survive document switches.
 */
class PiWebRelaysPanel extends HTMLElement {
  private contentValue: RelaysContent | undefined;
  private releaseLocalization: (() => void) | undefined;

  set content(value: RelaysContent | undefined) {
    if (value === this.contentValue) return;
    this.releaseLocalization?.();
    this.releaseLocalization = undefined;
    this.contentValue = value;
    this.subscribeLocalization();
    this.updateLocalization();
  }

  private subscribeLocalization(): void {
    if (this.isConnected && this.releaseLocalization === undefined) {
      this.releaseLocalization = this.contentValue?.localization.subscribe(() => { this.updateLocalization(); });
    }
  }

  /** Update chrome in place: never reload files, replace tabs, or disturb focus/scroll. */
  private updateLocalization(): void {
    const direction = this.contentValue?.localization.direction ?? "ltr";
    for (const region of [this.toolbar, this.tabStrip, this.viewer]) region.dir = direction;
    const title = this.toolbar.querySelector(".ui-toolbar-title");
    if (title !== null) title.textContent = relayText(this.contentValue, "relays");
    const refresh = this.toolbar.querySelector("[data-refresh]");
    refresh?.setAttribute("aria-label", relayText(this.contentValue, "refresh"));
    refresh?.setAttribute("title", relayText(this.contentValue, "refresh"));
    this.toolbar.querySelector("[data-relay-picker]")?.setAttribute("aria-label", relayText(this.contentValue, "relay"));
    this.tabStrip.setAttribute("aria-label", relayText(this.contentValue, "documents"));
    for (const chip of this.tabStrip.querySelectorAll(".contains-active")) chip.setAttribute("title", relayText(this.contentValue, "containsOpen"));
    if (this.documentContent?.kind === "loaded" && !this.documentContent.binary) {
      for (const table of this.viewer.querySelectorAll(".table-scroll")) table.setAttribute("aria-label", relayText(this.contentValue, "table"));
      for (const notice of this.viewer.querySelectorAll<HTMLElement>("[data-message]")) {
        if (notice.dataset["message"] === "partial") notice.textContent = relayText(this.contentValue, "partial");
        if (notice.dataset["message"] === "truncated") notice.textContent = relayText(this.contentValue, "truncated");
      }
    } else {
      const scrollTop = this.viewer.scrollTop;
      this.renderViewer();
      this.viewer.scrollTop = scrollTop;
    }
  }

  private integration: StylesheetIntegrationCapabilityV1 | undefined;
  private releaseStyles: (() => void) | undefined;

  set stylesheetIntegration(value: StylesheetIntegrationCapabilityV1 | undefined) {
    if (value === this.integration) return;
    this.releaseStyles?.();
    this.releaseStyles = undefined;
    this.integration = value;
    if (this.isConnected) this.releaseStyles = value?.registerRoot(this.root, { sharedUi: true });
  }

  connectedCallback(): void {
    this.subscribeLocalization();
    this.updateLocalization();
    this.releaseStyles ??= this.integration?.registerRoot(this.root, { sharedUi: true });
  }

  disconnectedCallback(): void {
    this.releaseLocalization?.();
    this.releaseLocalization = undefined;
    this.releaseStyles?.();
    this.releaseStyles = undefined;
  }

  private contextValue: WorkspacePanelContextV6 | undefined;
  private listing: RelaysListing | undefined;
  private invalidRelayLink = false;
  private selectedRelayPath: string | undefined;
  private documents: RelayDocumentsListing | undefined;
  private selectedDocumentPath: string | undefined;
  private documentContent: RelayDocumentContent | undefined;
  /** Directory paths currently expanded in the tab strip; an accordion spine, cleared on relay/workspace switch. */
  private expandedDirs = new Set<string>();
  private scanToken = 0;
  private readonly root: ShadowRoot;
  private readonly toolbar: HTMLElement;
  private readonly tabStrip: HTMLElement;
  private readonly viewer: HTMLElement;

  constructor() {
    super();
    this.root = this.attachShadow({ mode: "open" });
    this.root.innerHTML = `
      ${relaysStyles()}
      <section class="toolbar ui-toolbar" hidden></section>
      <nav class="document-tabs ui-tabs" aria-label="${escapeAttr(relayText(this.contentValue, "documents"))}" hidden></nav>
      <section class="viewer"><div class="empty">${escapeHtml(relayText(this.contentValue, "selectWorkspace"))}</div></section>
    `;
    this.toolbar = requiredRegion(this.root, ".toolbar");
    this.tabStrip = requiredRegion(this.root, "nav.document-tabs");
    this.viewer = requiredRegion(this.root, ".viewer");

    // Listeners bind once against the persistent regions and delegate to
    // whichever controls the latest region render produced.
    this.toolbar.addEventListener("click", (event) => {
      const button = event.target instanceof Element ? event.target.closest("button[data-refresh]") : null;
      if (button !== null) this.refresh();
    });
    this.toolbar.addEventListener("change", (event) => {
      const picker = event.target;
      if (!(picker instanceof HTMLSelectElement) || !picker.matches("select[data-relay-picker]")) return;
      const context = this.contextValue;
      if (context !== undefined) void this.openRelay(context, picker.value);
    });
    this.tabStrip.addEventListener("click", (event) => {
      const element = event.target instanceof Element ? event.target : null;
      const chip = element?.closest("button[data-directory-path]") ?? null;
      if (chip !== null) {
        const directoryPath = chip.getAttribute("data-directory-path");
        if (directoryPath !== null) this.toggleDirectory(directoryPath);
        return;
      }
      const tab = element?.closest("button[data-document-path]") ?? null;
      if (tab === null) return;
      const documentPath = tab.getAttribute("data-document-path");
      const context = this.contextValue;
      if (context !== undefined && documentPath !== null) void this.openDocument(context, documentPath);
    });
  }

  set context(value: WorkspacePanelContextV6 | undefined) {
    const previousKey = this.contextValue === undefined ? undefined : contextKey(this.contextValue);
    const nextKey = value === undefined ? undefined : contextKey(value);
    const previousRelay = linkedRelayPath(this.contextValue);
    const nextRelay = linkedRelayPath(value);
    this.contextValue = value;
    // Unrelated host renders should not rescan. A picker already starts its
    // load before publishing navigation, so adopting that route does not load twice.
    if (previousKey === nextKey && (previousRelay === nextRelay
      || (nextRelay !== undefined && nextRelay === this.selectedRelayPath))) return;
    this.expandedDirs = new Set();
    if (value === undefined) {
      ++this.scanToken;
      this.resetScanState();
      this.renderAll();
      return;
    }
    void this.scan(value, { relayPath: nextRelay });
  }

  /** Rescan relays, then reload the selected relay's documents and the open document. */
  private async scan(context: WorkspacePanelContextV6, selection: RelaySelection): Promise<void> {
    const token = ++this.scanToken;
    this.resetScanState();
    this.renderAll();

    const requestedPath = selection.relayPath ?? linkedRelayPath(context);
    if (requestedPath !== undefined && !isRelayPacketPath(requestedPath)) {
      this.invalidRelayLink = true;
      this.listing = { kind: "unavailable", detail: "" };
      this.renderAll();
      return;
    }
    const listing = await listWorkspaceRelays(context.helpers.files);
    if (!this.isCurrentScan(context, token)) return;
    // An exact link need not be under the discovery root. Keep that packet in
    // the picker even if the default root is absent/unavailable, and let its
    // own document load report a missing or unreadable target rather than
    // silently substituting another relay.
    const discovered = listing.kind === "loaded" ? listing.relays : [];
    this.listing = requestedPath === undefined ? listing : {
      kind: "loaded",
      relays: discovered.some((relay) => relay.path === requestedPath) ? discovered : [
        { name: documentName(requestedPath), path: requestedPath }, ...discovered,
      ],
    };
    // Default discovery remains most recently modified first.
    const relay = this.listing.kind === "loaded"
      ? this.listing.relays.find((candidate) => candidate.path === requestedPath) ?? this.listing.relays[0]
      : undefined;
    this.selectedRelayPath = relay?.path;
    this.renderToolbar();
    if (relay === undefined) {
      this.renderViewer();
      return;
    }
    await this.loadDocuments(context, token, relay.path, selection.documentPath);
  }

  private async openRelay(context: WorkspacePanelContextV6, relayPath: string): Promise<void> {
    const token = ++this.scanToken;
    this.selectedRelayPath = relayPath;
    this.expandedDirs = new Set();
    context.navigation?.set(RELAY_SELECTION_QUERY_KEY, relayPath);
    await this.loadDocuments(context, token, relayPath, undefined);
  }

  /** Expand or collapse a folder chip; the accordion rule keeps at most one expanded folder per level. */
  private toggleDirectory(directoryPath: string): void {
    if (this.documents?.kind !== "loaded") return;
    if (this.expandedDirs.has(directoryPath)) {
      for (const path of [...this.expandedDirs]) {
        if (path === directoryPath || path.startsWith(`${directoryPath}/`)) this.expandedDirs.delete(path);
      }
    } else {
      this.collapseSiblingDirectories(directoryPath);
      this.expandedDirs.add(directoryPath);
    }
    this.renderTabs();
    const chip = this.findDirectoryChip(directoryPath);
    // The innerHTML rebuild destroyed the clicked button; give focus back so
    // keyboard users stay on the control they just toggled.
    chip?.focus();
    if (this.expandedDirs.has(directoryPath)) this.scrollExpandedChildrenIntoView(chip);
  }

  /** Expanding a folder collapses its siblings (same parent) and everything expanded under them. */
  private collapseSiblingDirectories(directoryPath: string): void {
    const parentPath = directoryPath.slice(0, directoryPath.lastIndexOf("/"));
    for (const expanded of [...this.expandedDirs]) {
      if (expanded.slice(0, expanded.lastIndexOf("/")) !== parentPath) continue;
      this.expandedDirs.delete(expanded);
      for (const path of [...this.expandedDirs]) {
        if (path.startsWith(`${expanded}/`)) this.expandedDirs.delete(path);
      }
    }
  }

  /** Expand every ancestor of a freshly chosen default document so it is visible. */
  private revealDocument(documentPath: string): void {
    const documents = this.documents;
    if (documents?.kind !== "loaded") return;
    for (const path of ancestorDirectoryPaths(documents.tree, documentPath)) this.expandedDirs.add(path);
  }

  /** Drop expansion state for directories that vanished since the last scan. */
  private pruneExpandedDirs(tree: RelayTreeNode[]): void {
    const existing = collectDirectoryPaths(tree);
    for (const path of [...this.expandedDirs]) {
      if (!existing.has(path)) this.expandedDirs.delete(path);
    }
  }

  private findDirectoryChip(directoryPath: string): HTMLElement | undefined {
    return [...this.tabStrip.querySelectorAll("button[data-directory-path]")]
      .find((candidate): candidate is HTMLElement =>
        candidate instanceof HTMLElement && candidate.getAttribute("data-directory-path") === directoryPath);
  }

  private scrollExpandedChildrenIntoView(chip: HTMLElement | undefined): void {
    const firstChild = chip?.nextElementSibling;
    if (firstChild instanceof HTMLElement) firstChild.scrollIntoView({ inline: "nearest", block: "nearest" });
  }

  private async openDocument(context: WorkspacePanelContextV6, documentPath: string): Promise<void> {
    const token = ++this.scanToken;
    this.selectedDocumentPath = documentPath;
    // The tab set is unchanged: toggle the active marker on the mounted
    // buttons instead of rebuilding the strip, so its scroll position and
    // focus stay put. A different document starts reading from the top.
    this.updateActiveTab();
    this.viewer.scrollTop = 0;
    await this.loadDocumentContent(context, token, documentPath);
  }

  private async loadDocuments(context: WorkspacePanelContextV6, token: number, relayPath: string, preferredDocumentPath: string | undefined): Promise<void> {
    this.documents = undefined;
    this.selectedDocumentPath = undefined;
    this.documentContent = undefined;
    this.renderTabs();
    this.renderViewer();

    const documents = await listRelayDocumentTree(context.helpers.files, relayPath);
    if (!this.isCurrentScan(context, token)) return;
    this.documents = documents;

    const files = documents.kind === "loaded" ? flattenRelayTree(documents.tree) : [];
    const preferred = files.find((candidate) => candidate.path === preferredDocumentPath);
    const document = preferred ?? defaultRelayDocument(documents.kind === "loaded" ? documents.tree : []);
    this.selectedDocumentPath = document?.path;

    if (documents.kind === "loaded") this.pruneExpandedDirs(documents.tree);
    // A freshly chosen default must be visible; a restored preferred pick keeps
    // whatever the user expanded (a hidden pick is surfaced by the folder highlight).
    if (preferred === undefined && document !== undefined) this.revealDocument(document.path);
    this.renderTabs();
    if (document === undefined) {
      this.renderViewer();
      return;
    }
    await this.loadDocumentContent(context, token, document.path);
  }

  private async loadDocumentContent(context: WorkspacePanelContextV6, token: number, documentPath: string): Promise<void> {
    this.documentContent = undefined;
    this.renderViewer();

    const content = await readRelayDocument(context.helpers.files, documentPath);
    if (!this.isCurrentScan(context, token)) return;
    this.documentContent = content;
    this.renderViewer();
  }

  private refresh(): void {
    const context = this.contextValue;
    if (context === undefined) return;
    void this.scan(context, { relayPath: this.selectedRelayPath, documentPath: this.selectedDocumentPath });
  }

  private resetScanState(): void {
    this.listing = undefined;
    this.invalidRelayLink = false;
    this.selectedRelayPath = undefined;
    this.documents = undefined;
    this.selectedDocumentPath = undefined;
    this.documentContent = undefined;
  }

  private isCurrentScan(context: WorkspacePanelContextV6, token: number): boolean {
    return token === this.scanToken && this.contextValue !== undefined && contextKey(this.contextValue) === contextKey(context);
  }

  private renderAll(): void {
    this.renderToolbar();
    this.renderTabs();
    this.renderViewer();
  }

  private renderToolbar(): void {
    if (this.contextValue === undefined) {
      this.toolbar.hidden = true;
      this.toolbar.replaceChildren();
      return;
    }
    this.toolbar.hidden = false;
    this.toolbar.innerHTML = `
      <strong class="ui-toolbar-title">${escapeHtml(relayText(this.contentValue, "relays"))}</strong>
      <span class="toolbar-actions ui-toolbar-group">
        ${this.renderRelayPicker()}
        <button type="button" class="ui-button ui-button--compact ui-button--icon" data-refresh aria-label="${escapeAttr(relayText(this.contentValue, "refresh"))}" title="${escapeAttr(relayText(this.contentValue, "refresh"))}">${refreshIconSvg()}</button>
      </span>
    `;
  }

  private renderRelayPicker(): string {
    const listing = this.listing;
    if (listing?.kind !== "loaded" || listing.relays.length === 0) return "";
    const options = listing.relays.map((relay) => {
      const selected = relay.path === this.selectedRelayPath ? " selected" : "";
      return `<option value="${escapeAttr(relay.path)}"${selected}>${escapeHtml(relay.name)}</option>`;
    }).join("");
    return `<select dir="auto" class="ui-select" data-relay-picker aria-label="${escapeAttr(relayText(this.contentValue, "relay"))}">${options}</select>`;
  }

  private renderTabs(): void {
    const documents = this.documents;
    if (documents?.kind !== "loaded" || documents.documentCount === 0) {
      this.tabStrip.hidden = true;
      // A new tab set starts at the left edge, not at the previous set's offset.
      this.tabStrip.replaceChildren();
      this.tabStrip.scrollLeft = 0;
      return;
    }
    this.tabStrip.hidden = false;
    const containsActivePath = this.selectedDocumentPath === undefined
      ? undefined
      : collapsedAncestorOfSelectedFile(documents.tree, this.selectedDocumentPath, this.expandedDirs);
    // The strip element itself persists across re-renders, so replacing its
    // buttons keeps the container's horizontal scroll position.
    this.tabStrip.innerHTML = this.renderStripNodes(documents.tree, containsActivePath);
  }

  /**
   * Depth-first strip markup: an expanded folder wraps its chip and children
   * in one group element so nested tabs read as contained by their folder.
   * Collapsed folders (and folders without listed children) render as a bare chip.
   */
  private renderStripNodes(nodes: RelayTreeNode[], containsActivePath: string | undefined): string {
    return nodes.map((node) => {
      if (node.kind === "file") return this.renderFileTab(node);
      const chip = this.renderDirectoryChip(node, containsActivePath);
      if (!this.expandedDirs.has(node.path) || node.children.length === 0) return chip;
      return `<span class="directory-group ui-toolbar-group">${chip}${this.renderStripNodes(node.children, containsActivePath)}</span>`;
    }).join("");
  }

  private renderFileTab(file: RelayFileNode): string {
    const active = file.path === this.selectedDocumentPath;
    return `<button type="button" class="ui-button ui-tab document-tab${active ? " selected" : ""}" data-document-path="${escapeAttr(file.path)}" title="${escapeAttr(file.relativePath)}"${active ? ' aria-current="page"' : ""}><bdi>${escapeHtml(file.name)}</bdi></button>`;
  }

  private renderDirectoryChip(directory: RelayDirectoryNode, containsActivePath: string | undefined): string {
    const expanded = this.expandedDirs.has(directory.path);
    const containsActive = directory.path === containsActivePath;
    const title = containsActive ? relayText(this.contentValue, "containsOpen") : directory.relativePath;
    return `<button type="button" class="ui-button ui-tab document-tab directory-tab${containsActive ? " contains-active" : ""}" data-directory-path="${escapeAttr(directory.path)}" title="${escapeAttr(title)}" aria-expanded="${expanded ? "true" : "false"}">${chevronSvg()}<bdi>${escapeHtml(directory.name)}</bdi></button>`;
  }

  /** Move the active marker between the mounted tab buttons without rebuilding them. */
  private updateActiveTab(): void {
    for (const tab of this.tabStrip.querySelectorAll("button[data-document-path]")) {
      const active = tab.getAttribute("data-document-path") === this.selectedDocumentPath;
      tab.classList.toggle("selected", active);
      if (active) tab.setAttribute("aria-current", "page");
      else tab.removeAttribute("aria-current");
    }
    // The clicked tab is visible by definition, so no folder highlight remains.
    for (const chip of this.tabStrip.querySelectorAll("button[data-directory-path]")) chip.classList.remove("contains-active");
  }

  private renderViewer(): void {
    if (this.contextValue === undefined) {
      this.viewer.innerHTML = `<div class="empty">${escapeHtml(relayText(this.contentValue, "selectWorkspace"))}</div>`;
      return;
    }
    this.viewer.innerHTML = this.renderViewerContent();
  }

  private renderViewerContent(): string {
    const listing = this.listing;
    if (listing === undefined) return `<p class="muted">${escapeHtml(relayText(this.contentValue, "scanning", { path: relayValue(this.contentValue, RELAYS_ROOT) }))}</p>`;
    if (listing.kind === "unavailable") return renderErrorState(relayText(this.contentValue, "scanFailed"), this.invalidRelayLink ? relayText(this.contentValue, "invalidLink") : listing.detail);
    if (listing.kind === "missing" || listing.relays.length === 0) return renderEmptyState(this.contentValue);
    return this.renderSelectedRelay();
  }

  private renderSelectedRelay(): string {
    const documents = this.documents;
    if (documents === undefined) return `<p class="muted">${escapeHtml(relayText(this.contentValue, "loadingDocuments"))}</p>`;
    if (documents.kind === "unavailable") return renderErrorState(relayText(this.contentValue, "listFailed"), documents.detail);
    if (documents.kind === "missing") {
      return `<div class="empty-state"><strong>${escapeHtml(relayText(this.contentValue, "relayMissing"))}</strong><p>${escapeHtml(relayText(this.contentValue, "rescanRoot", { path: relayValue(this.contentValue, RELAYS_ROOT) }))}</p></div>`;
    }
    const partialNotice = documents.partial
      ? `<div class="status info" data-message="partial">${escapeHtml(relayText(this.contentValue, "partial"))}</div>`
      : "";
    if (documents.documentCount === 0) {
      return `${partialNotice}
        <div class="empty-state">
          <strong>${escapeHtml(relayText(this.contentValue, "noDocuments"))}</strong>
          <p>${escapeHtml(relayText(this.contentValue, "packetHelp", { charter: relayValue(this.contentValue, "charter.md"), status: relayValue(this.contentValue, "status.md"), log: relayValue(this.contentValue, "log.md"), decisions: relayValue(this.contentValue, "decisions.md") }))}</p>
        </div>
      `;
    }
    return `${partialNotice}${this.renderSelectedDocument()}`;
  }

  private renderSelectedDocument(): string {
    const documentPath = this.selectedDocumentPath;
    const content = this.documentContent;
    if (documentPath === undefined) return `<p class="muted">${escapeHtml(relayText(this.contentValue, "selectDocument"))}</p>`;
    if (content === undefined) return `<p class="muted">${escapeHtml(relayText(this.contentValue, "loadingDocument", { name: relayValue(this.contentValue, documentName(documentPath)) }))}</p>`;
    if (content.kind === "unavailable") return renderErrorState(relayText(this.contentValue, "readFailed"), content.detail);
    if (content.kind === "missing") {
      return `<div class="empty-state"><strong>${escapeHtml(relayText(this.contentValue, "documentMissing"))}</strong><p>${escapeHtml(relayText(this.contentValue, "rescanRelay"))}</p></div>`;
    }
    if (content.binary) {
      return `<div class="empty-state"><strong>${escapeHtml(relayText(this.contentValue, "binary", { name: relayValue(this.contentValue, documentName(documentPath)) }))}</strong><p>${escapeHtml(relayText(this.contentValue, "binaryHelp"))}</p></div>`;
    }
    const truncation = content.truncated
      ? `<div class="status info" data-message="truncated">${escapeHtml(relayText(this.contentValue, "truncated"))}</div>`
      : "";
    if (isMarkdownDocumentPath(documentPath)) {
      return `${truncation}<div dir="auto" class="document markdown">${renderRelayDocumentHtml(content.content, relayText(this.contentValue, "table"))}</div>`;
    }
    return `${truncation}<pre dir="ltr" class="document">${escapeHtml(content.content)}</pre>`;
  }
}

/** Shell regions come from a literal template; absence means the template broke. */
function requiredRegion(root: ShadowRoot, selector: string): HTMLElement {
  const element = root.querySelector(selector);
  if (!(element instanceof HTMLElement)) throw new Error(`relays panel shell is missing ${selector}`);
  return element;
}

/** Reload glyph matching the app's own refresh control (AppRefreshControl). */
function refreshIconSvg(): string {
  return `
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d="M20 6v5h-5"></path>
      <path d="M4 18v-5h5"></path>
      <path d="M18.2 9A7 7 0 0 0 6.1 6.8L4 9"></path>
      <path d="M5.8 15a7 7 0 0 0 12.1 2.2L20 15"></path>
    </svg>
  `;
}

/**
 * The folder chip to highlight when the selected document is hidden: the first
 * collapsed ancestor walking from the relay root. Undefined when every
 * ancestor is expanded (the tab is visible) or the file is not in the tree.
 */
export function collapsedAncestorOfSelectedFile(
  tree: RelayTreeNode[],
  filePath: string,
  expandedPaths: ReadonlySet<string>,
): string | undefined {
  let hiddenAncestor: string | undefined;
  const visit = (entries: RelayTreeNode[]): boolean => {
    for (const entry of entries) {
      if (entry.kind === "file") {
        if (entry.path === filePath) return true;
        continue;
      }
      if (hiddenAncestor === undefined && !expandedPaths.has(entry.path)) hiddenAncestor = entry.path;
      if (visit(entry.children)) return true;
      if (hiddenAncestor === entry.path) hiddenAncestor = undefined;
    }
    return false;
  };
  return visit(tree) ? hiddenAncestor : undefined;
}

function chevronSvg(): string {
  return `<svg class="chevron" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M6 4l4 4-4 4"></path></svg>`;
}

function contextKey(context: WorkspacePanelContextV6): string {
  return JSON.stringify([context.machine.id, context.workspace.projectId, context.workspace.id]);
}

function linkedRelayPath(context: WorkspacePanelContextV6 | undefined): string | undefined {
  const value = context?.navigation?.query[RELAY_SELECTION_QUERY_KEY];
  return typeof value === "string" ? value : value?.[0];
}

function documentName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

function renderEmptyState(content: RelaysContent | undefined): string {
  return `
    <div class="empty-state">
      <strong>${escapeHtml(relayText(content, "noRelays"))}</strong>
      <p>${escapeHtml(relayText(content, "emptyHelp", { path: relayValue(content, `${RELAYS_ROOT}/<name>/`) }))}</p>
    </div>
  `;
}

function renderErrorState(message: string, detail: string): string {
  return `<div class="status error"><strong>${escapeHtml(message)}</strong><pre dir="auto">${escapeHtml(detail)}</pre></div>`;
}

function relaysStyles(): string {
  return `
    <style>
      :host { display: contents; }
      /* Toolbar and tab strip are panel chrome: they must never flex-shrink
         (the app container is a fixed-height flex column; with shrink enabled
         the viewer's huge content basis starves them down to a sliver once a
         tall document renders). The viewer absorbs all shrinking instead. */
      .toolbar { flex: 0 0 auto; justify-content: space-between; padding-inline-start: 10px; }
      .toolbar[hidden], .document-tabs[hidden] { display: none; }
      .toolbar-actions { justify-content: flex-end; }
      .document-tabs { flex: 0 0 auto; overflow-x: auto; overflow-y: hidden; overscroll-behavior-x: contain; scrollbar-width: thin; }
      .viewer { flex: 1 1 auto; box-sizing: border-box; display: grid; align-content: start; gap: 12px; min-height: 0; overflow: auto; padding: 12px; }
      /* Grid children default to min-width: auto; without these caps a wide code
         block or table would silently stretch the whole viewer track. */
      .viewer > * { box-sizing: border-box; min-width: 0; max-width: 100%; }
      [data-refresh] svg { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; pointer-events: none; }
      select { min-width: 0; max-width: 240px; }
      /* Folder controls interleave with file tabs; shared groups keep nested controls contiguous. */
      .directory-tab .chevron { flex: 0 0 auto; width: 9px; height: 9px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; transition: transform 0.12s ease; }
      .document-tabs[dir="rtl"] .directory-tab .chevron { transform: scaleX(-1); }
      .directory-tab[aria-expanded="true"] .chevron, .document-tabs[dir="rtl"] .directory-tab[aria-expanded="true"] .chevron { transform: rotate(90deg); }
      /* The selection survives a folder collapse: the nearest collapsed ancestor
         highlights instead, without taking the fill reserved for the open document. */
      .directory-tab.contains-active { color: var(--pi-accent); }
      .directory-tab.contains-active::after { content: ""; width: 5px; height: 5px; border-radius: 50%; background: var(--pi-accent); }
      code, pre { direction: ltr; unicode-bidi: isolate; border: 1px solid var(--pi-border-muted); border-radius: 6px; background: var(--pi-bg); color: var(--pi-text-secondary); font: 12px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
      code { padding: 2px 5px; }
      pre { margin: 0; overflow: auto; padding: 8px; white-space: pre-wrap; overflow-wrap: anywhere; }
      .document.markdown { line-height: 1.5; overflow-wrap: anywhere; }
      .document.markdown p, .document.markdown ul, .document.markdown ol, .document.markdown pre, .document.markdown blockquote, .document.markdown .table-scroll { margin: 0 0 10px; }
      .document.markdown > :last-child { margin-bottom: 0; }
      .document.markdown h1, .document.markdown h2, .document.markdown h3, .document.markdown h4 { line-height: 1.25; margin: 14px 0 8px; }
      .document.markdown h1:first-child, .document.markdown h2:first-child, .document.markdown h3:first-child, .document.markdown h4:first-child { margin-top: 0; }
      .document.markdown h1 { font-size: 18px; }
      .document.markdown h2 { font-size: 16px; }
      .document.markdown h3 { font-size: 14px; }
      .document.markdown h4 { font-size: 13px; }
      .document.markdown ul, .document.markdown ol { padding-inline-start: 22px; }
      .document.markdown li + li { margin-top: 3px; }
      .document.markdown pre { white-space: pre; overflow-wrap: normal; }
      .document.markdown pre code { border: 0; background: transparent; padding: 0; }
      .document.markdown img { box-sizing: border-box; max-width: 100%; }
      .document.markdown blockquote { border-inline-start: 3px solid var(--pi-border-muted); color: var(--pi-muted); padding-inline-start: 10px; }
      .document.markdown a { color: var(--pi-accent); }
      .document.markdown .table-scroll { max-width: 100%; overflow-x: auto; }
      /* Cells wrap at word boundaries only: a wide table keeps its natural width
         and scrolls inside .table-scroll instead of being squeezed unreadably. */
      .document.markdown table { border-collapse: collapse; overflow-wrap: normal; }
      .document.markdown th, .document.markdown td { border: 1px solid var(--pi-border-muted); padding: 4px 8px; }
      .status pre { margin-top: 8px; }
      .muted { color: var(--pi-muted); }
      .empty-state { border: 1px dashed var(--pi-border-muted); border-radius: 8px; color: var(--pi-muted); padding: 12px; }
      .empty-state p { margin: 6px 0 0; }
      .status { border: 1px solid var(--pi-border); border-radius: 8px; padding: 10px; }
      .status.info { border-color: var(--pi-accent-border); background: var(--pi-bg-overlay-soft); }
      .status.error { border-color: var(--pi-danger); color: var(--pi-danger); }
      .empty { padding: 16px; color: var(--pi-muted); }
    </style>
  `;
}

function escapeHtml(value: unknown): string {
  return String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function escapeAttr(value: unknown): string {
  return escapeHtml(value).replaceAll('"', "&quot;");
}

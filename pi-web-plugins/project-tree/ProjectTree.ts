import { LitElement, css, html, nothing } from "lit";
import { repeat } from "lit/directives/repeat.js";
import type { PluginCatalogProject, PluginCatalogWorkspace, PluginLocalization, PluginNavigationDestination, PluginSessionSnapshot, PluginWorkspaceSelection, SidebarPanelContext, StylesheetIntegrationCapabilityV1 } from "@jmfederico/pi-web/plugin-api";
import type { ProjectTreeMessages } from "./projectTree.messages.js";
import { ProjectTreeState, canUpdate, errorText, type TreeList, type WorkspaceBranch } from "./treeState.js";
import { treeIcon } from "./treeIcons.js";

const tag = "pi-web-project-tree";
type SessionLabelRenderer = Awaited<ReturnType<NonNullable<SidebarPanelContext["resolveSessionLabels"]>>>;

export function defineProjectTree(): void {
  if (!customElements.get(tag)) customElements.define(tag, ProjectTree);
}

export class ProjectTree extends LitElement {
  static override properties = {
    context: { attribute: false }, messages: { attribute: false },
    localization: { attribute: false }, uiStyles: { attribute: false },
  };

  declare context?: SidebarPanelContext;
  declare messages?: ProjectTreeMessages;
  declare localization?: PluginLocalization;
  declare uiStyles?: StylesheetIntegrationCapabilityV1;
  private releaseStyles: (() => void) | undefined;
  private releaseLocalization: (() => void) | undefined;
  private releaseSessionChanges: (() => void) | undefined;
  // Catalog refresh replaces workspace snapshots, allowing failed or stale bindings to be read again.
  private readonly sessionLabelRenderers = new WeakMap<PluginCatalogWorkspace, SessionLabelRenderer | undefined>();
  private readonly requestedPins = new WeakSet<PluginCatalogWorkspace>();
  private focusedControl: HTMLElement | undefined;
  private tree: ProjectTreeState | undefined;
  private machineId: string | undefined;
  private openingWorkspace: PluginWorkspaceSelection | undefined;
  private actionError: { key: "openFailed" | "openWorkspaceFailed" | "startFailed" | "pinFailed" | "unpinFailed"; error: string } | undefined;

  override connectedCallback(): void {
    super.connectedCallback();
    this.requestUpdate();
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.tree?.dispose();
    this.tree = undefined;
    this.releaseSessionChanges?.();
    this.releaseSessionChanges = undefined;
    this.releaseStyles?.();
    this.releaseStyles = undefined;
    this.releaseLocalization?.();
    this.releaseLocalization = undefined;
  }

  protected override willUpdate(): void {
    const focus = this.shadowRoot?.activeElement;
    this.focusedControl = focus instanceof HTMLElement ? focus : undefined;
    const context = this.context;
    if (!this.isConnected || context === undefined) return;
    if (this.tree === undefined || this.machineId !== context.machine.id) {
      this.tree?.dispose();
      this.releaseSessionChanges?.();
      this.machineId = context.machine.id;
      this.openingWorkspace = undefined;
      this.actionError = undefined;
      const tree = new ProjectTreeState(context.catalog, () => { this.requestUpdate(); });
      this.tree = tree;
      this.releaseSessionChanges = context.subscribeSessionCatalogChanges?.((id) => { tree.invalidateSessions(id); });
      void tree.projects.load();
    }
    this.tree.reveal(context.selection, this.openingWorkspace);
  }

  protected override updated(): void {
    const focus = this.focusedControl;
    this.focusedControl = undefined;
    // Keyed rows survive reordering, but moving one can blur its controls.
    if (focus?.isConnected === true && this.shadowRoot?.activeElement === null && this.ownerDocument.activeElement === this.ownerDocument.body) {
      focus.focus({ preventScroll: true });
    }
    if (this.renderRoot instanceof ShadowRoot) this.releaseStyles ??= this.uiStyles?.registerRoot(this.renderRoot, { sharedUi: true });
    this.releaseLocalization ??= this.localization?.subscribe(() => { this.requestUpdate(); });
    const tree = this.tree;
    if (tree === undefined) return;
    const resolve = this.context?.resolveSessionLabels;
    const pins = this.context?.sessionPins;
    const { signal } = tree;
    for (const workspace of tree.visibleWorkspacesWithSessions()) {
      const target = { projectId: workspace.projectId, workspaceId: workspace.id };
      if (pins !== undefined && !this.requestedPins.has(workspace)) {
        this.requestedPins.add(workspace);
        // The host surfaces read failures. Refresh tree retries with a new workspace snapshot.
        void pins.load(target).catch(() => undefined);
      }
      if (resolve === undefined || this.sessionLabelRenderers.has(workspace)) continue;
      this.sessionLabelRenderers.set(workspace, undefined);
      void resolve(target, { signal }).then((render) => {
        if (signal.aborted) return;
        this.sessionLabelRenderers.set(workspace, render);
        this.requestUpdate();
      }, (error: unknown) => {
        if (!signal.aborted) console.warn(`Could not load Project Tree session labels for ${workspace.id}`, error);
      });
    }
  }

  private async runAction(key: NonNullable<ProjectTree["actionError"]>["key"], run: () => Promise<void>): Promise<void> {
    const tree = this.tree;
    this.actionError = undefined;
    this.requestUpdate();
    try {
      await run();
    } catch (error) {
      if (this.tree !== tree) return;
      this.actionError = { key, error: errorText(error) };
      this.requestUpdate();
    }
  }

  private open(destination: PluginNavigationDestination): Promise<void> {
    const context = this.context;
    if (context === undefined) return Promise.resolve();
    return this.runAction(destination.sessionId === undefined ? "openWorkspaceFailed" : "openFailed",
      () => context.navigate({ machineId: context.machine.id, ...destination }));
  }

  private async openWorkspace(target: PluginWorkspaceSelection): Promise<void> {
    // Selecting a workspace from its row must not also operate its disclosure.
    const opening = { ...target };
    this.openingWorkspace = opening;
    try {
      await this.open({ ...target, view: "navigation" });
      await this.updateComplete;
    } finally {
      if (this.openingWorkspace === opening) this.openingWorkspace = undefined;
    }
  }

  private async setPin(branch: WorkspaceBranch, sessionId: string, pinned: boolean): Promise<void> {
    const signal = this.tree?.signal;
    const { sessions, sessionPins } = this.context ?? {};
    if (signal === undefined || signal.aborted || sessions === undefined || sessionPins === undefined || branch.savingPins.has(sessionId)) return;
    branch.savingPins.add(sessionId);
    try {
      await this.runAction(pinned ? "pinFailed" : "unpinFailed", async () => {
        const target = { ...branch.target, sessionId };
        await (pinned ? sessions.pin(target, { signal }) : sessions.unpin(target, { signal }));
        // Don't wait for a broadcast to see the acknowledgement in this browser.
        if (!signal.aborted) await sessionPins.load(branch.target).catch(() => undefined);
      });
    } finally {
      branch.savingPins.delete(sessionId);
      if (this.tree?.signal === signal) this.requestUpdate();
    }
  }

  protected override render() {
    const tree = this.tree;
    const text = this.messages;
    if (tree === undefined || text === undefined) return nothing;
    const result = tree.result;
    return html`
      <nav aria-label=${text.t("projectTree")}>
        <header class="ui-toolbar tree-header">
          <span class="ui-toolbar-title">${text.t("projects")}</span>
          <button type="button" class="ui-button ui-button--icon" title=${text.t("refresh")} aria-label=${text.t("refresh")}
            ?disabled=${tree.selection?.saving === true} @click=${() => { void tree.refresh(); }}>
            ${treeIcon("refresh")}
          </button>
        </header>
        ${this.actionError === undefined ? nothing : html`<p class="notice error" role="alert">${text.t(this.actionError.key, { error: this.actionError.error })}</p>`}
        ${result === undefined ? nothing : html`<div class="notice" role="status">
          ${result.updated === 0 ? nothing : text.t(result.archived ? "restored" : "archived", { count: result.updated })}
          ${result.firstError === undefined ? nothing : html`<div class="error">${text.t("failed", { count: result.failed, error: result.firstError })}</div>`}
        </div>`}
        ${this.list(tree.projects, text.t("noProjects"), (project) => this.renderProject(tree, project, text), text, "roots")}
      </nav>`;
  }

  private list<Row extends { readonly id: string }>(list: Pick<TreeList<Row>, "rows" | "pending" | "error" | "load">, empty: string, renderRow: (row: Row) => unknown, text: ProjectTreeMessages, className = "branch") {
    return html`
      ${list.error === undefined ? nothing : html`<div class="notice list-notice error">
        <span role="alert">${text.t("loadFailed", { error: list.error })}</span>
        <button type="button" class="ui-button ui-button--compact" @click=${() => { void list.load(true); }}>${text.t("retry")}</button>
      </div>`}
      ${list.pending !== undefined && list.rows === undefined ? html`<p class="notice list-notice" role="status">${text.t("loading")}</p>` : nothing}
      ${list.rows?.length === 0 && list.error === undefined ? html`<p class="notice list-notice">${empty}</p>` : nothing}
      <ul class=${className} aria-busy=${String(list.pending !== undefined)}>${repeat(list.rows ?? [], (row) => row.id, renderRow)}</ul>`;
  }

  private renderProject(tree: ProjectTreeState, project: PluginCatalogProject, text: ProjectTreeMessages) {
    const branch = tree.project(project.id);
    const ownsSelection = tree.selection?.workspace.target.projectId === project.id;
    return html`<li>
      <button type="button" class="ui-button tree-row project" title=${project.path} aria-expanded=${String(branch.expanded)}
        ?disabled=${ownsSelection && tree.selection?.saving === true} @click=${() => {
          branch.expanded = !branch.expanded;
          if (branch.expanded) void tree.loadProject(branch);
          else if (ownsSelection) tree.selection = undefined;
          this.requestUpdate();
        }}><span class="chevron" aria-hidden="true"></span>${treeIcon("project")}<span class="row-name">${project.name}</span></button>
      ${branch.expanded ? html`<div class="children">${this.list(branch.workspaces, text.t("noWorkspaces"), (workspace) => this.renderWorkspace(tree, workspace, text), text)}</div>` : nothing}
    </li>`;
  }

  private renderWorkspace(tree: ProjectTreeState, workspace: PluginCatalogWorkspace, text: ProjectTreeMessages) {
    const branch = tree.workspace({ projectId: workspace.projectId, workspaceId: workspace.id });
    const batch = tree.selection?.workspace === branch ? tree.selection : undefined;
    const saving = batch?.saving === true;
    const active = this.context?.selection.selectedWorkspace?.id === workspace.id && this.context.selection.selectedProject?.id === workspace.projectId;
    const sessions = this.context?.sessions;
    const startSession = this.context?.startSession;
    const disclosureLabel = text.t(branch.expanded ? "hideWorkspaceSessions" : "showWorkspaceSessions", { workspace: workspace.label });
    const startLabel = text.t("startSession", { workspace: workspace.label });
    const archiveLabel = text.t("archivedSessions");
    const selectLabel = text.t("selectSessions");
    const canSelect = branch.sessions.rows?.some((session) => canUpdate(session, branch.archived)) === true;
    return html`<li>
      <div class="row-line" ?data-active-workspace=${active}>
        <button type="button" class="ui-button ui-button--icon tool" title=${disclosureLabel} aria-label=${disclosureLabel}
          aria-expanded=${String(branch.expanded)} ?disabled=${saving} @click=${() => {
            branch.expanded = !branch.expanded;
            if (branch.expanded) void branch.sessions.load();
            else if (batch !== undefined) tree.selection = undefined;
            this.requestUpdate();
          }}><span class="chevron" aria-hidden="true"></span></button>
        <button type="button" class="ui-button tree-row workspace" title=${workspace.path} aria-current=${active ? "true" : nothing}
          @click=${() => { void this.openWorkspace(branch.target); }}>
          ${treeIcon("workspace")}<span class="row-name">${workspace.label}</span>
        </button>
        ${startSession === undefined ? nothing : html`
          <button type="button" class="ui-button ui-button--icon tool" title=${startLabel} aria-label=${startLabel}
            @click=${() => { void this.runAction("startFailed", () => startSession(branch.target)); }}>${treeIcon("plus")}</button>`}
        ${branch.expanded ? html`<div class="workspace-actions" role="group" aria-label=${text.t("workspaceActions", { workspace: workspace.label })}>
          <button type="button" class="ui-button ui-button--icon tool archive-toggle" title=${archiveLabel} aria-label=${archiveLabel}
            aria-pressed=${String(branch.archived)} ?disabled=${batch !== undefined} @click=${() => {
              branch.archived = !branch.archived;
              this.requestUpdate();
            }}>${treeIcon("archive")}</button>
          ${sessions === undefined ? nothing : html`
            <button type="button" class="ui-button ui-button--icon tool selection-toggle" title=${selectLabel} aria-label=${selectLabel}
              aria-pressed=${String(batch !== undefined)} ?disabled=${tree.selection?.saving === true || (batch === undefined && !canSelect)} @click=${(event: Event) => {
                if (batch === undefined) {
                  tree.startSelection(branch);
                  this.requestUpdate();
                } else this.exitSelection(tree, event, canSelect);
              }}>${treeIcon("select")}</button>`}
        </div>` : nothing}
      </div>
      ${!branch.expanded ? nothing : html`<div class="children">
        ${branch.archived ? html`<div class="notice archive-label">${text.t("archivedSessions")}</div>` : nothing}
        ${batch === undefined ? nothing : html`<div class="workspace-tools selection ui-toolbar ui-toolbar--borderless">
          <span class="selection-count" role="status">${saving ? text.t("saving") : text.t("selected", { count: batch.checked.size })}</span>
          <div class="ui-toolbar-group">
            <button type="button" class="ui-button ui-button--compact ui-button--primary"
              ?disabled=${saving || sessions === undefined || batch.checked.size === 0 || branch.sessions.pending !== undefined || branch.sessions.error !== undefined}
              @click=${() => { if (sessions !== undefined) void tree.updateChecked(sessions, text.t("changed")); }}>${text.t(branch.archived ? "restore" : "archive")}</button>
            <button type="button" class="ui-button ui-button--compact" ?disabled=${saving} @click=${(event: Event) => {
              this.exitSelection(tree, event, canSelect);
            }}>${text.t("done")}</button>
          </div>
        </div>`}
        ${this.renderSessions(workspace, branch, batch, text)}
      </div>`}
    </li>`;
  }

  private exitSelection(tree: ProjectTreeState, event: Event, canSelect: boolean): void {
    const row = event.currentTarget instanceof HTMLElement ? event.currentTarget.closest("li") : null;
    tree.selection = undefined;
    this.requestUpdate();
    void this.updateComplete.then(() => {
      row?.querySelector<HTMLButtonElement>(canSelect ? ".selection-toggle" : ".archive-toggle")?.focus();
    });
  }

  private renderSessions(workspace: PluginCatalogWorkspace, branch: WorkspaceBranch, batch: ProjectTreeState["selection"], text: ProjectTreeMessages) {
    const list = branch.sessions;
    const rows = list.rows?.filter((row) => row.archived === branch.archived);
    const renderLabels = this.sessionLabelRenderers.get(workspace);
    const pins = this.context?.sessionPins?.ids(branch.target);
    return this.list({ rows, pending: list.pending, error: list.error, load: () => list.load(true) },
      text.t(branch.archived ? "noArchivedSessions" : "noSessions"), (session) =>
        this.renderSession(branch, session, batch, text, renderLabels, pins), text);
  }

  private renderSession(branch: WorkspaceBranch, session: PluginSessionSnapshot, batch: ProjectTreeState["selection"], text: ProjectTreeMessages, renderLabels: SessionLabelRenderer | undefined, pins: readonly string[] | undefined) {
    const selection = this.context?.selection;
    const current = selection?.selectedProject?.id === branch.target.projectId && selection.selectedWorkspace?.id === branch.target.workspaceId
      && selection.selectedSession?.id === session.id;
    const savedName = session.name?.trim();
    const name = savedName === undefined || savedName === "" ? text.t("untitled") : savedName;
    const labels = renderLabels?.(session);
    const attention = this.context?.sessionAttention?.(session);
    const legacyBusy = attention === undefined && !session.archived && session.runtime === "busy";
    const pinned = this.context?.sessionPins === undefined ? session.pinned : pins?.includes(session.id) === true;
    const canPin = pins !== undefined && this.context?.sessions !== undefined && !session.archived && batch === undefined;
    const pinLabel = text.t("pinSession", { session: name });
    return html`<li class="row-line" ?data-current=${current} ?data-unread=${attention?.unread === true}>
      ${batch === undefined ? nothing : html`<label class="check-target">
        <input type="checkbox" aria-label=${text.t("selectSession", { session: name })} .checked=${batch.checked.has(session.id)}
          ?disabled=${batch.saving || !canUpdate(session, branch.archived)} @change=${(event: Event) => {
            if (!(event.currentTarget instanceof HTMLInputElement)) return;
            if (event.currentTarget.checked) batch.checked.add(session.id);
            else batch.checked.delete(session.id);
            this.requestUpdate();
          }}>
      </label>`}
      <div class="session-content">
        <div class="row-line">
          <button type="button" class="ui-button tree-row session" title=${name} aria-current=${current ? "page" : nothing}
            @click=${() => { void this.open({ ...branch.target, sessionId: session.id, view: "chat" }); }}>
            ${batch === undefined ? treeIcon("session") : nothing}<span class="row-name">${name}</span>
            ${attention?.indicator ?? (legacyBusy ? html`<span class="row-status running" role="img" title=${text.t("running")} aria-label=${text.t("running")}>${treeIcon("running")}</span>` : nothing)}
            ${!canPin && pinned ? html`<span class="row-status" role="img" title=${text.t("pinned")} aria-label=${text.t("pinned")}>${treeIcon("pin")}</span>` : nothing}
          </button>
          ${canPin ? html`<button type="button" class="ui-button ui-button--icon tool" aria-label=${pinLabel}
            title=${pinned ? text.t("unpinSession", { session: name }) : pinLabel} aria-pressed=${String(pinned)}
            aria-disabled=${branch.savingPins.has(session.id) ? "true" : nothing}
            @click=${() => { void this.setPin(branch, session.id, !pinned); }}>${treeIcon("pin")}</button>` : nothing}
        </div>
        ${labels === undefined || labels.length === 0 ? nothing : html`<div class="session-labels">${labels}</div>`}
      </div>
    </li>`;
  }

  static override styles = css`
    :host { display: block; min-inline-size: 0; color: var(--pi-text); font-family: var(--pi-font); }
    .tree-header { justify-content: space-between; padding-inline: 12px 4px; }
    .tree-header .ui-button { border-color: transparent; background: transparent; color: var(--pi-muted); }
    .tree-header .ui-button:hover { background: var(--pi-surface-hover); color: var(--pi-text); }
    svg { display: block; inline-size: 16px; block-size: 16px; flex: none; }
    ul { list-style: none; margin: 0; padding: 0; }
    .roots { padding-block: 4px; }
    .children { margin-inline-start: 16px; border-inline-start: 1px solid var(--pi-border-muted); }
    .row-line { display: flex; align-items: stretch; min-inline-size: 0; }
    .tree-row.ui-button { display: flex; justify-content: start; gap: 8px; width: 100%; min-inline-size: 0; min-block-size: 40px; padding-inline: 12px; border: 0; border-radius: 0; background: transparent; text-align: start; }
    .tree-row.ui-button:focus-visible, .tool.ui-button:focus-visible { outline-offset: -3px; }
    .tree-row.ui-button:hover, .tool.ui-button:hover { background: var(--pi-surface-hover); }
    .tree-row > svg { color: var(--pi-muted); }
    .project { font-weight: 650; }
    .tree-row.workspace { font-weight: 550; padding-inline-start: 0; }
    .row-name { flex: 1; min-inline-size: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
    .row-line[data-active-workspace] .workspace > svg { color: var(--pi-accent); }
    .row-line[data-current] { background: var(--pi-selection-bg); border-inline-start: 2px solid var(--pi-accent); }
    .row-line[data-current] .session, .row-line[data-unread] .session { font-weight: 650; }
    .row-line[data-unread] .session { color: var(--pi-text-bright); }
    .row-line[data-current] .session > svg { color: var(--pi-accent); }
    .tool.ui-button[aria-disabled="true"] { opacity: 0.6; cursor: wait; }
    .session-content { flex: 1; min-inline-size: 0; }
    .session-labels { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px; padding-inline: 36px 12px; padding-block-end: 8px; color: var(--pi-muted); font-size: .875em; overflow-wrap: anywhere; }
    .check-target + .session-content .session { padding-inline-start: 0; }
    .check-target + .session-content .session-labels { padding-inline-start: 0; }
    .row-status { color: var(--pi-muted); flex: none; }
    .running { color: var(--pi-accent); }
    .workspace-actions { display: flex; flex: none; align-items: stretch; }
    .tool.ui-button { flex: none; min-inline-size: 40px; min-block-size: 40px; border: 0; border-radius: 0; background: transparent; color: var(--pi-muted); }
    .tool.ui-button[aria-pressed="true"] { background: var(--pi-selection-bg); color: var(--pi-accent); }
    .workspace-tools.ui-toolbar { display: flex; flex-wrap: wrap; gap: 4px; padding: 4px 8px; background: var(--pi-surface); }
    .selection-count { margin-inline-end: auto; font-size: .875em; font-variant-numeric: tabular-nums; align-self: center; }
    .check-target { display: grid; place-items: center; flex: 0 0 40px; }
    input { accent-color: var(--pi-accent); }
    .chevron { color: var(--pi-muted); inline-size: 6px; block-size: 6px; margin-inline: 2px 4px; border-right: 1.5px solid; border-bottom: 1.5px solid; transform: rotate(-45deg); }
    [aria-expanded="true"] > .chevron { transform: rotate(45deg); }
    [aria-expanded="false"] > .chevron:dir(rtl) { transform: rotate(135deg); }
    .notice { margin: 0; padding: 8px 12px; color: var(--pi-muted); font-size: .875em; overflow-wrap: anywhere; }
    .notice .ui-button { margin-inline-start: 4px; }
    .error { color: var(--pi-danger, var(--pi-error)); }
    .archive-label { font-weight: 600; padding-block-end: 4px; }
  `;
}

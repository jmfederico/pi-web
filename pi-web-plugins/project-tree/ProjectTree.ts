import { LitElement, css, html, nothing } from "lit";
import { repeat } from "lit/directives/repeat.js";
import type { PluginCatalogProject, PluginCatalogWorkspace, PluginLocalization, PluginNavigationDestination, PluginSessionSnapshot, PluginWorkspaceSelection, SidebarPanelContext, SidebarRowTarget, StylesheetIntegrationCapabilityV1 } from "@jmfederico/pi-web/plugin-api";
import type { ProjectTreeMessages } from "./projectTree.messages.js";
import { ProjectTreeState, canUpdate, errorText, workspaceSessionRows, type TreeList, type WorkspaceBranch } from "./treeState.js";
import { treeIcon } from "./treeIcons.js";

const tag = "pi-web-project-tree";
type SessionLabelRenderer = Awaited<ReturnType<NonNullable<SidebarPanelContext["resolveSessionLabels"]>>>;

export function defineProjectTree(): void {
  if (!customElements.get(tag)) customElements.define(tag, ProjectTree);
}

function orderRows<Row extends { readonly id: string }>(rows: readonly Row[], ids: readonly string[]): Row[] {
  const rank = new Map(ids.map((id, index) => [id, index]));
  return [...rows].sort((a, b) => (rank.get(a.id) ?? ids.length) - (rank.get(b.id) ?? ids.length));
}

export function focusProjectTree(body: HTMLElement): boolean {
  const tree = body.querySelector(tag);
  return tree instanceof ProjectTree && tree.focusEntry();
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
  private releaseTreeChanges: (() => void) | undefined;
  // Catalog refresh replaces workspace snapshots, allowing failed or stale bindings to be read again.
  private readonly sessionLabelRenderers = new WeakMap<PluginCatalogWorkspace, SessionLabelRenderer | undefined>();
  private readonly requestedPins = new WeakSet<PluginCatalogWorkspace>();
  private readonly requestedWorkspaceOrder = new WeakSet<PluginCatalogProject>();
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
    this.releaseTreeChanges?.();
    this.releaseTreeChanges = undefined;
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
      this.releaseTreeChanges?.();
      this.machineId = context.machine.id;
      this.openingWorkspace = undefined;
      this.actionError = undefined;
      const tree = new ProjectTreeState(context.catalog, () => { this.requestUpdate(); });
      this.tree = tree;
      this.releaseSessionChanges = context.subscribeSessionCatalogChanges?.((id) => { tree.invalidateSessions(id); });
      this.releaseTreeChanges = context.subscribeTreeChanges?.(() => { void tree.refresh(); });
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
    const order = this.context?.rowOrder;
    if (order !== undefined) for (const project of tree.projects.rows ?? []) {
      if (!tree.project(project.id).expanded || this.requestedWorkspaceOrder.has(project)) continue;
      this.requestedWorkspaceOrder.add(project);
      void order.load(project.id).catch(() => undefined);
    }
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

  focusEntry(): boolean {
    const rows = this.treeRows();
    const target = rows.find((row) => row.getAttribute("aria-current") === "page")
      ?? rows[0] ?? this.renderRoot.querySelector<HTMLElement>("nav");
    if (target === null) return false;
    this.focusTreeTarget(target);
    return this.shadowRoot?.activeElement === target;
  }

  private treeRows(): HTMLButtonElement[] {
    return Array.from(this.renderRoot.querySelectorAll<HTMLButtonElement>("button.tree-row:not(:disabled)"));
  }

  private focusTreeTarget(target: HTMLElement): void {
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  private readonly onTreeKeydown = (event: KeyboardEvent): void => {
    if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const focused = event.target;
    if (!(focused instanceof HTMLElement)) return;
    const rows = this.treeRows();
    if (rows.length === 0) return;
    const index = focused instanceof HTMLButtonElement ? rows.indexOf(focused) : -1;
    if (index < 0 && focused !== event.currentTarget) return;

    let target: HTMLElement | undefined;
    switch (event.key) {
      case "ArrowUp": target = rows[Math.max(0, index - 1)]; break;
      case "ArrowDown": target = rows[Math.min(rows.length - 1, index + 1)]; break;
      case "Home": target = rows[0]; break;
      case "End": target = rows.at(-1); break;
      case "ArrowLeft":
      case "ArrowRight": {
        if (index < 0) return;
        const item = focused.closest("li");
        const disclosure = item?.querySelector<HTMLButtonElement>(":scope > .row-line > button[aria-expanded]");
        const forward = event.key === (focused.matches(":dir(rtl)") ? "ArrowLeft" : "ArrowRight");
        const expanded = disclosure?.getAttribute("aria-expanded") === "true";
        if (disclosure !== null && disclosure !== undefined && !disclosure.disabled && expanded !== forward) {
          disclosure.click();
        } else if (forward && expanded) {
          target = rows[index + 1];
          if (target?.closest("li")?.parentElement?.closest("li") !== item) target = undefined;
        } else if (!forward && !expanded) {
          const parent = item?.parentElement?.closest("li");
          target = parent?.querySelector<HTMLButtonElement>(":scope > .row-line > button.tree-row:not(:disabled)") ?? undefined;
        }
        break;
      }
      default: return;
    }
    event.preventDefault();
    event.stopPropagation();
    if (target !== undefined && target !== focused) this.focusTreeTarget(target);
  };

  protected override render() {
    const tree = this.tree;
    const text = this.messages;
    if (tree === undefined || text === undefined) return nothing;
    const result = tree.result;
    return html`
      <nav aria-label=${text.t("projectTree")} tabindex="-1" @keydown=${this.onTreeKeydown}>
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
        ${this.list(tree.projects, text.t("noProjects"), (project) => this.renderProject(tree, project, text), text, "roots", this.context?.rowOrder?.ids())}
      </nav>`;
  }

  private list<Row extends { readonly id: string }>(list: Pick<TreeList<Row>, "rows" | "pending" | "error" | "load">, empty: string, renderRow: (row: Row) => unknown, text: ProjectTreeMessages, className = "branch", order: readonly string[] = []) {
    const rows = list.rows ?? [];
    const ordered = order.length === 0 ? rows : orderRows(rows, order);
    return html`
      ${list.error === undefined ? nothing : html`<div class="notice list-notice error">
        <span role="alert">${text.t("loadFailed", { error: list.error })}</span>
        <button type="button" class="ui-button ui-button--compact" @click=${() => { void list.load(true); }}>${text.t("retry")}</button>
      </div>`}
      ${list.pending !== undefined && list.rows === undefined ? html`<p class="notice list-notice" role="status">${text.t("loading")}</p>` : nothing}
      ${list.rows?.length === 0 && list.error === undefined ? html`<p class="notice list-notice">${empty}</p>` : nothing}
      <ul class=${className} aria-busy=${String(list.pending !== undefined)}>${repeat(ordered, (row) => row.id, renderRow)}</ul>`;
  }

  private rowActions(target: SidebarRowTarget, name: string, text: ProjectTreeMessages) {
    const open = this.context?.openRowActions;
    if (open === undefined) return nothing;
    const label = text.t("rowActions", { name });
    return html`<button type="button" class="ui-button ui-button--icon ui-popup-trigger tool" aria-expanded="false"
      aria-label=${label} title=${label} @click=${(event: MouseEvent) => {
        if (event.currentTarget instanceof HTMLButtonElement) open(target, event.currentTarget, { order: "host" });
      }}>⋯</button>`;
  }

  private renderProject(tree: ProjectTreeState, project: PluginCatalogProject, text: ProjectTreeMessages) {
    const branch = tree.project(project.id);
    const ownsSelection = tree.selection?.workspace.target.projectId === project.id;
    return html`<li>
      <div class="row-line"><button type="button" class="ui-button tree-row project" title=${project.path} aria-expanded=${String(branch.expanded)}
        ?disabled=${ownsSelection && tree.selection?.saving === true} @click=${() => {
          branch.expanded = !branch.expanded;
          if (branch.expanded) void tree.loadProject(branch);
          else if (ownsSelection) tree.selection = undefined;
          this.requestUpdate();
        }}><span class="chevron" aria-hidden="true"></span>${treeIcon("project")}<span class="row-name">${project.name}</span></button>
      ${this.rowActions({ kind: "project", projectId: project.id }, project.name, text)}</div>
      ${branch.expanded ? html`<div class="children">${this.list(branch.workspaces, text.t("noWorkspaces"), (workspace) => this.renderWorkspace(tree, workspace, text), text, "branch", this.context?.rowOrder?.ids(project.id))}</div>` : nothing}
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
      <div class="row-line workspace-line" ?data-active-workspace=${active} @click=${(event: MouseEvent) => {
        if (event.target === event.currentTarget) void this.openWorkspace(branch.target);
      }}>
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
        ${batch === undefined ? this.rowActions({ kind: "workspace", ...branch.target }, workspace.label, text) : nothing}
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
    const renderLabels = this.sessionLabelRenderers.get(workspace);
    const pins = this.context?.sessionPins?.ids(branch.target);
    const rows = list.rows === undefined ? undefined : workspaceSessionRows(list.rows, branch.archived, pins);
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
    const pinned = this.context?.sessionPins === undefined ? session.pinned : pins?.includes(session.id) === true;
    const canPin = pins !== undefined && this.context?.sessions !== undefined && !session.archived && batch === undefined;
    const pinLabel = text.t("pinSession", { session: name });
    const icon = this.renderSessionIcon(session, attention, !canPin && pinned, batch !== undefined, text);
    const open = () => { void this.open({ ...branch.target, sessionId: session.id, view: "chat" }); };
    return html`<li class="row-line session-line" ?data-current=${current} ?data-unread=${attention?.unread === true}
      @click=${(event: MouseEvent) => {
        // Only extend the hit target to row-owned surfaces. Buttons, checkboxes,
        // and contributed label content keep their own click behavior.
        if (event.target instanceof Element && event.target.matches(".session-line, .session-content, .session-content > .row-line, .session-labels")) open();
      }}>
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
          <button type="button" class="ui-button tree-row session" title=${name} aria-current=${current ? "page" : nothing} @click=${open}>
            <span class="row-name">${name}</span>${icon}
          </button>
          ${canPin ? html`<button type="button" class="ui-button ui-button--icon tool pin-toggle" aria-label=${pinLabel}
            title=${pinned ? text.t("unpinSession", { session: name }) : pinLabel} aria-pressed=${String(pinned)}
            aria-disabled=${branch.savingPins.has(session.id) ? "true" : nothing}
            @click=${() => { void this.setPin(branch, session.id, !pinned); }}>${treeIcon("pin")}</button>` : nothing}
          ${batch === undefined ? this.rowActions({ kind: "session", ...branch.target, sessionId: session.id }, name, text) : nothing}
        </div>
        ${labels === undefined || labels.length === 0 ? nothing : html`<div class="session-labels">${labels}</div>`}
      </div>
    </li>`;
  }

  private renderSessionIcon(session: PluginSessionSnapshot, attention: ReturnType<NonNullable<SidebarPanelContext["sessionAttention"]>> | undefined, pinned: boolean, selecting: boolean, text: ProjectTreeMessages) {
    // Older hosts supply markup but don't expose the activity state behind it.
    if (attention?.activity === undefined && attention?.indicator !== undefined) {
      return html`<span class="session-icon">${attention.indicator}</span>`;
    }
    const activity = attention?.activity ?? (!session.archived && session.runtime === "busy" ? "working" : "idle");
    const unread = attention?.unread === true;
    const icon = activity === "needs-input" ? "attention" : activity === "sending" ? "sending" : activity === "working" ? "running" : pinned ? "pin" : "session";
    const labels = [];
    if (unread) labels.push(text.t("unread"));
    if (activity === "needs-input") labels.push(text.t("needsInput"));
    if (activity === "sending") labels.push(text.t("sending"));
    if (activity === "working") labels.push(text.t("running"));
    if (pinned) labels.push(text.t("pinned"));
    if (labels.length === 0 && selecting) return nothing;
    const label = labels.join(" · ");
    return html`<span class="session-icon" data-activity=${activity} ?data-unread=${unread}
      role=${label ? "img" : nothing} aria-label=${label || nothing} title=${label || nothing}>${treeIcon(icon)}</span>`;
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
    .tree-row.project:hover, .workspace-line:hover, .session-line:hover { background: var(--pi-surface-hover); }
    .workspace-line, .session-line { cursor: pointer; }
    .session-labels > * { cursor: auto; }
    .tree-row > svg { color: var(--pi-muted); }
    .project { font-weight: 650; }
    .tree-row.workspace { font-weight: 550; padding-inline-start: 0; }
    .row-name { flex: 1; min-inline-size: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
    .row-line[data-active-workspace] .workspace > svg { color: var(--pi-accent); }
    .session-line { border-inline-start: 2px solid transparent; }
    .session-line[data-current] { background: var(--pi-selection-bg); border-inline-start-color: var(--pi-accent); }
    .row-line[data-current] .session, .row-line[data-unread] .session { font-weight: 650; }
    .row-line[data-unread] .session { color: var(--pi-text-bright); }
    .session-icon { color: var(--pi-muted); flex: none; order: -1; }
    :where(.row-line[data-current]) .session-icon, .session-icon[data-unread] { color: var(--pi-accent); }
    .session-icon[data-activity="working"] { color: var(--pi-success); }
    .session-icon[data-activity="sending"] { color: var(--pi-accent); }
    .session-icon[data-activity="needs-input"] { color: var(--pi-warning); }
    .session-icon[data-unread] svg { stroke-width: 2.5; }
    .session-icon:is([data-unread][data-activity="idle"], [data-activity="needs-input"]) > svg,
    .pin-toggle[aria-pressed="true"] > svg {
      fill: color-mix(in srgb, currentColor 28%, transparent);
    }
    @media (prefers-reduced-motion: no-preference) {
      .session-icon:is([data-activity="working"], [data-activity="sending"]) > svg {
        animation: tree-session-work-pulse 1.15s ease-in-out infinite;
      }
    }
    @keyframes tree-session-work-pulse {
      0%, 100% { transform: scale(.9); opacity: .7; }
      50% { transform: scale(1.12); opacity: 1; }
    }
    .tool.ui-button[aria-disabled="true"] { opacity: 0.6; cursor: wait; }
    .session-content { flex: 1; min-inline-size: 0; }
    .session-labels { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px; padding-inline: 36px 12px; padding-block-end: 8px; color: var(--pi-muted); font-size: .875em; overflow-wrap: anywhere; }
    .check-target + .session-content .session { padding-inline-start: 0; }
    .check-target + .session-content .session-labels { padding-inline-start: 0; }
    .workspace-actions { display: flex; flex: none; align-items: stretch; }
    nav { container-type: inline-size; }
    @container (max-width: 290px) {
      .workspace-line:has(.workspace-actions) { display: grid; grid-template-columns: auto minmax(0, 1fr) repeat(2, auto); }
      .workspace-line > .workspace-actions { grid-column: 2 / -1; }
    }
    .tool.ui-button { flex: none; min-inline-size: 40px; min-block-size: 40px; border: 0; border-radius: 0; background: transparent; color: var(--pi-muted); }
    .tool.ui-button[aria-pressed="true"] { color: var(--pi-accent); }
    .tool.ui-button[aria-pressed="true"]:not(.pin-toggle) { background: var(--pi-selection-bg); }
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

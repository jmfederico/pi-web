import { LitElement, css, html, nothing } from "lit";
import { repeat } from "lit/directives/repeat.js";
import { styleMap } from "lit/directives/style-map.js";
import type { ListReorderCapabilityV1, PluginBrowserSessionList, PluginNavigationOrderScope, PluginCatalogProject, PluginCatalogWorkspace, PluginLocalization, PluginNavigationDestination, PluginNavigationRowLabels, PluginNavigationRowTarget, PluginSessionAttention, PluginSessionSnapshot, SidebarPanelContextV6, StylesheetIntegrationCapabilityV1 } from "@jmfederico/pi-web/plugin-api";
import type { ProjectTreeMessages } from "./projectTree.messages.js";
import { managedAttention, orderedRows, pinnableRoot, visibleSessions } from "../sessionHierarchy.js";
import { ProjectTreeState, canUpdate, errorText, workspaceSessionTree, type TreeList, type WorkspaceBranch } from "./treeState.js";
import { treeIcon } from "./treeIcons.js";
import { TreeReorder, type TreeReorderRow } from "./treeReorder.js";

const tag = "pi-web-project-tree";

export function defineProjectTree(): void {
  if (!customElements.get(tag)) customElements.define(tag, ProjectTree);
}

function sessionName(session: PluginSessionSnapshot, text: ProjectTreeMessages): string {
  const name = session.name?.trim();
  return name === undefined || name === "" ? text.t("untitled") : name;
}

export function focusProjectTree(body: HTMLElement): boolean {
  const tree = body.querySelector(tag);
  return isProjectTree(tree) && tree.focusEntry();
}

export function visibleProjectTreeSessionIds(body: HTMLElement, list: PluginBrowserSessionList): readonly string[] | undefined {
  return body.querySelector<HTMLElement & Partial<Pick<ProjectTree, "visibleSessionIds">>>(tag)?.visibleSessionIds?.(list);
}

function isProjectTree(element: Element | null): element is HTMLElement & Pick<ProjectTree, "focusEntry"> {
  // Another machine's copy of this plugin can have defined the element first.
  return element instanceof HTMLElement && "focusEntry" in element && typeof element.focusEntry === "function";
}

export class ProjectTree extends LitElement {
  static override properties = {
    context: { attribute: false }, messages: { attribute: false },
    localization: { attribute: false }, uiStyles: { attribute: false }, listReorder: { attribute: false },
  };

  declare context?: SidebarPanelContextV6;
  declare messages?: ProjectTreeMessages;
  declare localization?: PluginLocalization;
  declare uiStyles?: StylesheetIntegrationCapabilityV1;
  declare listReorder?: ListReorderCapabilityV1;
  private reorder?: TreeReorder;
  private releaseStyles: (() => void) | undefined;
  private releaseLocalization: (() => void) | undefined;
  private releaseCatalogChanges: (() => void) | undefined;
  // Catalog refresh replaces workspace snapshots, allowing failed or stale bindings to be read again.
  private readonly rowLabels = new WeakMap<PluginCatalogWorkspace, PluginNavigationRowLabels | undefined>();
  private readonly requestedPins = new WeakSet<PluginCatalogWorkspace>();
  private readonly requestedWorkspaceOrder = new WeakSet<PluginCatalogProject>();
  private focusedControl: HTMLElement | undefined;
  private tree: ProjectTreeState | undefined;
  /** The host ends this with the panel's time on screen for one machine. */
  private mountedSignal: AbortSignal | undefined;
  private actionError: { key: "openFailed" | "openWorkspaceFailed" | "startFailed" | "pinFailed" | "unpinFailed" | "reorderFailed"; error: string } | undefined;

  override connectedCallback(): void {
    super.connectedCallback();
    this.requestUpdate();
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.reorder?.reset();
    this.tree?.dispose();
    this.tree = undefined;
    this.releaseCatalogChanges?.();
    this.releaseCatalogChanges = undefined;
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
    const { machine, mountSignal = context.helpers.signal } = context.helpers;
    if (mountSignal.aborted) {
      this.reorder?.reset();
      return;
    }
    // A cached client may still supply the original flat-list controller.
    if (this.reorder === undefined && this.listReorder?.supportsScopedLists === true) {
      this.reorder = new TreeReorder(this, this.listReorder, (scope, move) => {
        const machine = this.context?.helpers.machine;
        const { tree, mountedSignal } = this;
        if (machine === undefined || tree === undefined || mountedSignal === undefined || mountedSignal.aborted) return;
        const signal = AbortSignal.any([tree.signal, mountedSignal]);
        void this.runAction("reorderFailed", () => machine.order.move(scope, move, { signal }));
      });
    }
    if (this.tree === undefined || this.mountedSignal !== mountSignal) {
      this.reorder?.reset();
      this.tree?.dispose();
      this.releaseCatalogChanges?.();
      this.mountedSignal = mountSignal;
      this.actionError = undefined;
      const tree = new ProjectTreeState(machine.catalog, () => { this.requestUpdate(); });
      this.tree = tree;
      this.releaseCatalogChanges = machine.onCatalogChange((change) => {
        switch (change.kind) {
          case "projects": void tree.refreshTopology(change.projectId); break;
          case "sessions": tree.invalidateSessions(change); break;
        }
      }, { signal: mountSignal });
      void machine.order.load({ kind: "projects" }).catch(() => undefined);
      void tree.projects.load();
    }
    this.tree.reveal(context.state, () => machine.sessions.browser.getSnapshot()?.loading === true);
  }

  protected override updated(): void {
    this.reorder?.checkConnected();
    const focus = this.focusedControl;
    this.focusedControl = undefined;
    // Keyed rows survive reordering, but moving one can blur its controls.
    if (focus?.isConnected === true && this.shadowRoot?.activeElement === null && this.ownerDocument.activeElement === this.ownerDocument.body) {
      focus.focus({ preventScroll: true });
    }
    if (this.renderRoot instanceof ShadowRoot) this.releaseStyles ??= this.uiStyles?.registerRoot(this.renderRoot, { sharedUi: true });
    this.releaseLocalization ??= this.localization?.subscribe(() => { this.requestUpdate(); });
    const { tree, context } = this;
    if (tree === undefined || context === undefined || this.mountedSignal?.aborted === true) return;
    const { order, navigationRows } = context.helpers.machine;
    for (const project of tree.projects.rows ?? []) {
      if (!tree.project(project.id).expanded || this.requestedWorkspaceOrder.has(project)) continue;
      this.requestedWorkspaceOrder.add(project);
      void order.load({ kind: "workspaces", projectId: project.id }).catch(() => undefined);
    }
    const { signal } = tree;
    for (const workspace of tree.visibleWorkspacesWithSessions()) {
      const target = { projectId: workspace.projectId, workspaceId: workspace.id };
      if (!this.requestedPins.has(workspace)) {
        this.requestedPins.add(workspace);
        // The host surfaces read failures. Refresh tree retries with a new workspace snapshot.
        void order.load({ kind: "session-pins", ...target }).catch(() => undefined);
      }
      if (this.rowLabels.has(workspace)) continue;
      this.rowLabels.set(workspace, undefined);
      void navigationRows.resolveLabels(target, { signal }).then((labels) => {
        if (signal.aborted) return;
        this.rowLabels.set(workspace, labels);
        this.requestUpdate();
      }, (error: unknown) => {
        if (!signal.aborted) console.warn(`Could not load Project Tree labels for ${workspace.id}`, error);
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
      () => context.helpers.navigate({ machineId: context.machine.id, ...destination }));
  }

  private setWorkspaceExpanded(tree: ProjectTreeState, branch: WorkspaceBranch, expanded: boolean): void {
    if (branch.expanded === expanded) return;
    const batch = tree.selection?.workspace === branch ? tree.selection : undefined;
    if (batch?.saving === true) return;
    if (expanded) void tree.showSessions(branch, branch.archived);
    else {
      branch.expanded = false;
      if (batch !== undefined) tree.selection = undefined;
    }
    this.requestUpdate();
  }

  private async setPin(branch: WorkspaceBranch, sessionId: string, pinned: boolean): Promise<void> {
    const signal = this.tree?.signal;
    const machine = this.context?.helpers.machine;
    if (signal === undefined || signal.aborted || machine === undefined || branch.savingPins.has(sessionId)) return;
    branch.savingPins.add(sessionId);
    try {
      await this.runAction(pinned ? "pinFailed" : "unpinFailed", async () => {
        const target = { ...branch.target, sessionId };
        await (pinned ? machine.sessions.pin(target, { signal }) : machine.sessions.unpin(target, { signal }));
        // Don't wait for a broadcast to see the acknowledgement in this browser.
        if (!signal.aborted) await machine.order.load({ kind: "session-pins", ...branch.target }).catch(() => undefined);
      });
    } finally {
      branch.savingPins.delete(sessionId);
      if (this.tree?.signal === signal) this.requestUpdate();
    }
  }

  visibleSessionIds(list: PluginBrowserSessionList): readonly string[] | undefined {
    return this.tree?.visibleSessionIds(list);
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
    return Array.from(this.renderRoot.querySelectorAll<HTMLButtonElement>("button.tree-row:not(:disabled, [inert])"));
  }

  private focusTreeTarget(target: HTMLElement): void {
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  // Keep one keyed list across group toggles: a promoted manual fork can
  // change display parent without losing focus or its checked state.
  private sessionArrow(item: HTMLLIElement, focused: HTMLElement, forward: boolean): HTMLElement | undefined {
    const toggle = item.querySelector<HTMLButtonElement>(".agent-toggle");
    const depth = Number(item.dataset["depth"]);
    if (toggle === focused) {
      const expanded = toggle.getAttribute("aria-expanded") === "true";
      if (expanded !== forward) {
        toggle.click();
        return undefined;
      }
      if (!forward) return item.querySelector<HTMLElement>(".session") ?? undefined;
    } else if (forward && toggle !== null) return toggle;
    if (forward) {
      const next = item.nextElementSibling;
      return next instanceof HTMLLIElement && Number(next.dataset["depth"]) > depth ? next.querySelector<HTMLElement>(".session") ?? undefined : undefined;
    }
    for (let parent = item.previousElementSibling; parent instanceof HTMLLIElement; parent = parent.previousElementSibling) {
      if (Number(parent.dataset["depth"]) < depth) {
        return parent.querySelector<HTMLElement>(item.hasAttribute("data-managed") ? ".agent-toggle" : ".session") ?? undefined;
      }
    }
    return item.parentElement?.closest("li")?.querySelector<HTMLElement>(".workspace:not(:disabled)") ?? undefined;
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
        const forward = event.key === (focused.matches(":dir(rtl)") ? "ArrowLeft" : "ArrowRight");
        if (item?.hasAttribute("data-depth") === true) {
          target = this.sessionArrow(item, focused, forward);
          break;
        }
        const disclosure = item?.querySelector<HTMLButtonElement>(":scope > .row-line > button[aria-expanded]");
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
    const { tree, context, messages: text } = this;
    if (tree === undefined || context === undefined || text === undefined || this.mountedSignal?.aborted === true) return nothing;
    const scope = { kind: "projects" } as const;
    const result = tree.result;
    return html`
      <nav aria-label=${text.t("projectTree")} tabindex="-1" @keydown=${this.onTreeKeydown}
        @pointerdown=${(event: PointerEvent) => { this.reorder?.clearDragClickOnPress(event); }}
        @contextmenu=${(event: MouseEvent) => { if (this.reorder?.interaction.draggingId !== undefined) event.preventDefault(); }}>
        <header class="ui-toolbar tree-header">
          <span class="ui-toolbar-title">${text.t("projects")}</span>
          <button type="button" class="ui-button ui-button--icon" title=${text.t("refresh")} aria-label=${text.t("refresh")}
            ?disabled=${tree.selection?.saving === true} @click=${() => {
              void context.helpers.machine.order.load({ kind: "projects" }).catch(() => undefined);
              void tree.refresh();
            }}>
            ${treeIcon("refresh")}
          </button>
        </header>
        ${this.actionError === undefined ? nothing : html`<p class="notice error" role="alert">${text.t(this.actionError.key, { error: this.actionError.error })}</p>`}
        ${result === undefined ? nothing : html`<div class="notice" role="status">
          ${result.updated === 0 ? nothing : text.t(result.archived ? "restored" : "archived", { count: result.updated })}
          ${result.firstError === undefined ? nothing : html`<div class="error">${text.t("failed", { count: result.failed, error: result.firstError })}</div>`}
        </div>`}
        <span id="main-workspace-description" hidden>${text.t("mainWorkspace")}</span>
        <span class="list-reorder-status" role="status">${this.reorder?.interaction.announcement}</span>
        ${this.list(tree.projects, text.t("noProjects"), (project, drag) => this.renderProject(context, tree, project, text, drag), text, "roots",
          { scope, ids: context.helpers.machine.order.ids(scope), label: (project) => project.name })}
      </nav>`;
  }

  private list<Row extends { readonly id: string }>(list: Pick<TreeList<Row>, "rows" | "pending" | "error" | "load">, empty: string,
    renderRow: (row: Row, drag: TreeReorderRow | undefined, groupId: string | undefined) => unknown, text: ProjectTreeMessages, className: string,
    order: { scope: PluginNavigationOrderScope; ids: readonly string[] | undefined; label: (row: Row) => string; eligible?: (row: Row) => boolean; rootId?: (row: Row) => string }) {
    const rows = list.rows ?? [];
    const ordered = order.scope.kind === "session-pins" || order.ids === undefined || order.ids.length === 0 ? rows : orderedRows(rows, order.ids);
    const eligible = order.ids === undefined ? [] : ordered.filter((row) => order.eligible?.(row) ?? true);
    const dragRows = this.reorder?.bind(order.scope, eligible.map((row) => ({ id: row.id, label: order.label(row) })));
    return html`
      ${list.error === undefined ? nothing : html`<div class="notice list-notice error">
        <span role="alert">${text.t("loadFailed", { error: list.error })}</span>
        <button type="button" class="ui-button ui-button--compact" @click=${() => { void list.load(true); }}>${text.t("retry")}</button>
      </div>`}
      ${list.pending !== undefined && list.rows === undefined ? html`<p class="notice list-notice" role="status">${text.t("loading")}</p>` : nothing}
      ${list.rows?.length === 0 && list.error === undefined ? html`<p class="notice list-notice">${empty}</p>` : nothing}
      <ul class=${className} aria-busy=${String(list.pending !== undefined)}>${repeat(ordered, (row) => row.id, (row) => renderRow(row, dragRows?.get(row.id), dragRows?.get(order.rootId?.(row) ?? row.id)?.id))}</ul>`;
  }

  private rowActions(context: SidebarPanelContextV6, target: PluginNavigationRowTarget, name: string, text: ProjectTreeMessages) {
    const label = text.t("rowActions", { name });
    return html`<button type="button" class="ui-button ui-button--icon ui-popup-trigger tool" aria-expanded="false"
      aria-label=${label} title=${label} @click=${(event: MouseEvent) => {
        if (event.currentTarget instanceof HTMLButtonElement) {
          const { machine, mountSignal = context.helpers.signal } = context.helpers;
          machine.navigationRows.openActions(target, event.currentTarget, { order: "host", signal: mountSignal });
        }
      }}>⋯</button>`;
  }

  private renderProject(context: SidebarPanelContextV6, tree: ProjectTreeState, project: PluginCatalogProject, text: ProjectTreeMessages, drag: TreeReorderRow | undefined) {
    const branch = tree.project(project.id);
    const scope = { kind: "workspaces", projectId: project.id } as const;
    const ownsSelection = tree.selection?.workspace.target.projectId === project.id;
    return html`<li>
      <div class="row-line">
        <button type="button" class=${`ui-button tree-row project ${drag?.className ?? ""}`} data-reorder-id=${drag?.id ?? nothing}
          title=${project.path} aria-expanded=${String(branch.expanded)}
          @pointerdown=${drag?.begin} @lostpointercapture=${drag?.lostCapture}
          ?disabled=${ownsSelection && tree.selection?.saving === true} @click=${(event: MouseEvent) => {
            if (this.reorder?.consumeClick(event) === true) return;
            if (!branch.expanded) void tree.openProject(branch);
            else {
              branch.expanded = false;
              if (ownsSelection) tree.selection = undefined;
            }
            this.requestUpdate();
          }}><span class="chevron" aria-hidden="true"></span>${treeIcon("project")}<span class="row-name">${project.name}</span></button>
        ${this.rowActions(context, { kind: "project", projectId: project.id }, project.name, text)}
      </div>
      ${branch.expanded ? html`<div class="children">
        ${this.list(branch.workspaces, text.t("noWorkspaces"), (workspace, workspaceDrag) => this.renderWorkspace(context, tree, workspace, text, workspaceDrag), text, "branch",
          { scope, ids: context.helpers.machine.order.ids(scope), label: (workspace) => workspace.label })}
      </div>` : nothing}
    </li>`;
  }

  private renderWorkspace(context: SidebarPanelContextV6, tree: ProjectTreeState, workspace: PluginCatalogWorkspace, text: ProjectTreeMessages, drag: TreeReorderRow | undefined) {
    const branch = tree.workspace({ projectId: workspace.projectId, workspaceId: workspace.id });
    const batch = tree.selection?.workspace === branch ? tree.selection : undefined;
    const saving = batch?.saving === true;
    const active = context.state.selectedWorkspace?.id === workspace.id && context.state.selectedProject?.id === workspace.projectId;
    const { sessions } = context.helpers.machine;
    const disclosureLabel = text.t(branch.expanded ? "hideWorkspaceSessions" : "showWorkspaceSessions", { workspace: workspace.label });
    const startLabel = text.t("startSession", { workspace: workspace.label });
    const archiveLabel = text.t("archivedSessions");
    const selectLabel = text.t("selectSessions");
    const canSelect = branch.sessions.rows?.some((session) => canUpdate(session, branch.archived)) === true;
    const toggle = () => { this.setWorkspaceExpanded(tree, branch, !branch.expanded); };
    const activate = () => {
      if (active) toggle();
      else {
        this.setWorkspaceExpanded(tree, branch, true);
        void this.open({ ...branch.target, view: "navigation" });
      }
    };
    return html`<li>
      <div class="row-line workspace-line" ?data-active-workspace=${active} @click=${(event: MouseEvent) => {
        if (event.target === event.currentTarget) activate();
      }}>
        <button type="button" class="ui-button ui-button--icon tool" title=${disclosureLabel} aria-label=${disclosureLabel}
          aria-expanded=${String(branch.expanded)} ?disabled=${saving} @click=${toggle}><span class="chevron" aria-hidden="true"></span></button>
        <button type="button" class=${`ui-button tree-row workspace ${drag?.className ?? ""}`} data-reorder-id=${drag?.id ?? nothing}
          title=${workspace.isMain ? `${text.t("mainWorkspace")}\n${workspace.path}` : workspace.path}
          aria-describedby=${workspace.isMain ? "main-workspace-description" : nothing}
          aria-current=${active ? "true" : nothing} aria-expanded=${active ? String(branch.expanded) : nothing}
          ?disabled=${active && saving} @pointerdown=${drag?.begin} @lostpointercapture=${drag?.lostCapture}
          @click=${(event: MouseEvent) => { if (this.reorder?.consumeClick(event) !== true) activate(); }}>
          ${treeIcon(workspace.isMain ? "mainWorkspace" : "workspace")}<span class="row-name">${workspace.label}</span>
        </button>
        <button type="button" class="ui-button ui-button--icon tool" title=${startLabel} aria-label=${startLabel}
          @click=${() => {
            const { machine, mountSignal = context.helpers.signal } = context.helpers;
            void this.runAction("startFailed", () => machine.navigationRows.startSession(branch.target, { signal: mountSignal }));
          }}>${treeIcon("plus")}</button>
        ${batch === undefined ? this.rowActions(context, { kind: "workspace", ...branch.target }, workspace.label, text) : nothing}
        ${branch.expanded ? html`<div class="workspace-actions" role="group" aria-label=${text.t("workspaceActions", { workspace: workspace.label })}>
          <button type="button" class="ui-button ui-button--icon tool archive-toggle" title=${archiveLabel} aria-label=${archiveLabel}
            aria-pressed=${String(branch.archived)} ?disabled=${batch !== undefined} @click=${() => {
              void tree.showSessions(branch, !branch.archived);
              this.requestUpdate();
            }}>${treeIcon("archive")}</button>
          <button type="button" class="ui-button ui-button--icon tool selection-toggle" title=${selectLabel} aria-label=${selectLabel}
            aria-pressed=${String(batch !== undefined)} ?disabled=${tree.selection?.saving === true || (batch === undefined && !canSelect)} @click=${(event: Event) => {
              if (batch === undefined) {
                tree.startSelection(branch);
                this.requestUpdate();
              } else this.exitSelection(tree, event, canSelect);
            }}>${treeIcon("select")}</button>
        </div>` : nothing}
      </div>
      ${!branch.expanded ? nothing : html`<div class="children">
        ${branch.archived ? html`<div class="notice archive-label">${text.t("archivedSessions")}</div>` : nothing}
        ${batch === undefined ? nothing : html`<div class="workspace-tools selection ui-toolbar ui-toolbar--borderless">
          <span class="selection-count" role="status">${saving ? text.t("saving") : text.t("selected", { count: batch.checked.size })}</span>
          <div class="ui-toolbar-group">
            <button type="button" class="ui-button ui-button--compact ui-button--primary"
              ?disabled=${saving || batch.checked.size === 0 || branch.sessions.pending !== undefined || branch.sessions.error !== undefined}
              @click=${() => { void tree.updateChecked(sessions, text.t("changed")); }}>${text.t(branch.archived ? "restore" : "archive")}</button>
            <button type="button" class="ui-button ui-button--compact" ?disabled=${saving} @click=${(event: Event) => {
              this.exitSelection(tree, event, canSelect);
            }}>${text.t("done")}</button>
          </div>
        </div>`}
        ${this.renderSessions(context, workspace, branch, batch, text)}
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

  private renderSessions(context: SidebarPanelContextV6, workspace: PluginCatalogWorkspace, branch: WorkspaceBranch, batch: ProjectTreeState["selection"], text: ProjectTreeMessages) {
    const list = branch.sessions;
    const labels = this.rowLabels.get(workspace);
    const scope = { kind: "session-pins", ...branch.target } as const;
    const pins = context.helpers.machine.order.ids(scope);
    const pinnedIds = new Set(pins);
    const tree = workspaceSessionTree(list.rows ?? [], branch.archived, pins);
    const rows = list.rows === undefined ? undefined : visibleSessions(tree.rows, list.expandedAgents);
    const attention = managedAttention(tree.rows, (session) => context.helpers.machine.sessions.attention(session));
    return this.list({ rows, pending: list.pending, error: list.error, load: () => list.load(true) },
      text.t(branch.archived ? "noArchivedSessions" : "noSessions"), (row, drag, groupId) => {
        const { id, session, depth } = row;
        const count = tree.agentCounts.get(id);
        const expanded = list.expandedAgents.has(id);
        const mark = expanded ? undefined : attention.get(id);
        return html`<li data-depth=${depth} ?data-managed=${row.agentParent !== undefined} data-reorder-group-id=${groupId ?? nothing}
          style=${styleMap({ "--session-indent": `${String(Math.min(depth, 6) * 12)}px` })}>
          ${this.renderSession(context, branch, session, batch, text, labels?.session(session), pins, drag)}
          ${count === undefined ? nothing : html`<button type="button" class="ui-button tree-row agent-toggle ui-nav-row-disclosure"
            aria-expanded=${String(expanded)} @click=${() => {
              if (expanded) list.expandedAgents.delete(id);
              else list.expandedAgents.add(id);
              this.requestUpdate();
            }}>
            <span class="chevron" aria-hidden="true"></span>
            <span>${text.t("agentSubsessions", { count })}</span>
            ${mark === undefined ? nothing : this.renderSessionIcon(mark, false, false, text)}
          </button>`}
        </li>`;
      }, text, "branch",
      { scope, ids: branch.archived ? undefined : pins, label: ({ session }) => sessionName(session, text), rootId: (row) => row.rootId,
        eligible: ({ session }) => batch === undefined && pinnableRoot(session) && pinnedIds.has(session.id) });
  }

  private renderSession(context: SidebarPanelContextV6, branch: WorkspaceBranch, session: PluginSessionSnapshot, batch: ProjectTreeState["selection"], text: ProjectTreeMessages, labels: readonly unknown[] | undefined, pins: readonly string[] | undefined, drag: TreeReorderRow | undefined) {
    const selection = context.state;
    const current = selection.selectedProject?.id === branch.target.projectId && selection.selectedWorkspace?.id === branch.target.workspaceId
      && selection.selectedSession?.id === session.id;
    const name = sessionName(session, text);
    const attention = context.helpers.machine.sessions.attention(session);
    const pinned = pinnableRoot(session) && pins?.includes(session.id) === true;
    const canPin = pins !== undefined && pinnableRoot(session) && batch === undefined;
    const pinLabel = text.t("pinSession", { session: name });
    const icon = this.renderSessionIcon(attention, !canPin && pinned, batch !== undefined, text);
    const open = () => { void this.open({ ...branch.target, sessionId: session.id, view: "chat" }); };
    return html`<div class="row-line session-line" ?data-current=${current} ?data-unread=${attention.unread}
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
          <button type="button" class=${`ui-button tree-row session ${drag?.className ?? ""}`} data-reorder-id=${drag?.id ?? nothing}
            title=${name} aria-current=${current ? "page" : nothing}
            @pointerdown=${drag?.begin} @lostpointercapture=${drag?.lostCapture}
            @click=${(event: MouseEvent) => { if (this.reorder?.consumeClick(event) !== true) open(); }}>
            <span class="row-name">${name}</span>${icon}
          </button>
          ${canPin ? html`<button type="button" class="ui-button ui-button--icon tool pin-toggle" aria-label=${pinLabel}
            title=${pinned ? text.t("unpinSession", { session: name }) : pinLabel} aria-pressed=${String(pinned)}
            aria-disabled=${branch.savingPins.has(session.id) ? "true" : nothing}
            @click=${() => { void this.setPin(branch, session.id, !pinned); }}>${treeIcon("pin")}</button>` : nothing}
          ${batch === undefined ? this.rowActions(context, { kind: "session", ...branch.target, sessionId: session.id }, name, text) : nothing}
        </div>
        ${labels === undefined || labels.length === 0 ? nothing : html`<div class="session-labels">${labels}</div>`}
      </div>
    </div>`;
  }

  private renderSessionIcon({ unread, activity }: PluginSessionAttention, pinned: boolean, selecting: boolean, text: ProjectTreeMessages) {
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
    :host { display: flex; flex: 1 1 auto; min-inline-size: 0; min-block-size: 0; overflow: hidden; color: var(--pi-text); font-family: var(--pi-font); }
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
    .tree-row.project:hover, .tree-row.agent-toggle:hover, .workspace-line:hover, .session-line:hover { background: var(--pi-surface-hover); }
    .workspace-line, .session-line { cursor: pointer; }
    .session-labels > * { cursor: auto; }
    .tree-row > svg { color: var(--pi-muted); }
    .project { font-weight: 650; }
    .tree-row.workspace { font-weight: 550; padding-inline-start: 0; }
    .row-name { flex: 1; min-inline-size: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
    .row-line[data-active-workspace] .workspace > svg { color: var(--pi-accent); }
    .session-line { border-inline-start: 2px solid transparent; padding-inline-start: var(--session-indent); }
    .tree-row.agent-toggle { padding-inline-start: calc(var(--session-indent) + 26px); color: var(--pi-muted); font-size: .875em; white-space: normal; }
    .agent-toggle > .session-icon { order: 0; }
    .agent-toggle > .chevron { flex: none; }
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
    nav { flex: 1 1 auto; container-type: inline-size; overflow: auto; }
    .tree-row[data-reorder-id] { position: relative; cursor: grab; -webkit-user-select: none; user-select: none; -webkit-touch-callout: none; }
    .tree-row[data-reorder-id].dragging { cursor: grabbing; }
    .tree-row.list-drag-preview.ui-button { background: var(--pi-surface); border: 1px solid var(--pi-border); }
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

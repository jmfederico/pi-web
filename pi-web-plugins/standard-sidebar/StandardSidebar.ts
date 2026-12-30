import { LitElement, html, nothing, type PropertyValues } from "lit";
import { repeat } from "lit/directives/repeat.js";
import { styleMap } from "lit/directives/style-map.js";
import type {
  ListReorderCapabilityV1, PluginBrowserSession, PluginBrowserSessionCommand, PluginBrowserSessionList, PluginBrowserNavigationRows, PluginNavigationRowAttention,
  PluginLocalization, PluginNavigationRowTarget, SidebarFocusTarget, SidebarPanelContextV6, StylesheetIntegrationCapabilityV1,
} from "@jmfederico/pi-web/plugin-api";
import type { StandardSidebarMessages } from "./standardSidebar.messages.js";
import { MIN_SECTION_HEIGHT, normalizeHeight, readSectionHeights, saveSectionHeights, type ResizableSection } from "./sectionHeights.js";
import { defineSectionResizeHandle } from "./SectionResizeHandle.js";
import { agentAttention, belongsToSessionGroup, includeHiddenAgentSelection, orderedRows, sessionBranches, visibleCandidateIds, visibleSessions, type SessionGroup as Scope } from "./sessionTree.js";
import { panelStyles } from "./panelStyles.js";
import { createSectionReorder, type ReorderRow } from "./sectionReorder.js";

const tag = "pi-web-bundled-standard-sidebar";
const interactiveRowContent = "a[href],button,input,select,textarea,summary,[role='button'],[role='link'],[contenteditable='true']";

function treeIndent(depth = 0, agentOffset = 0) {
  return { "--depth": String(Math.min(depth, 2)), "--agent-offset": `${String(agentOffset)}px` };
}
const sections = ["projects", "workspaces", "sessions"] as const;
const minimumMeasurement = { height: MIN_SECTION_HEIGHT, maxHeight: MIN_SECTION_HEIGHT };
const emptySessions: readonly PluginBrowserSession[] = [];
type SectionReorder = ReturnType<typeof createSectionReorder>;

export function defineStandardSidebar(): void {
  defineSectionResizeHandle();
  if (!customElements.get(tag)) customElements.define(tag, StandardSidebar);
}

export function focusStandardSidebar(body: HTMLElement, target?: SidebarFocusTarget): boolean | Promise<boolean> {
  const panel = body.querySelector<StandardSidebar>(tag);
  return panel?.focusSection(target) ?? false;
}

export function visibleStandardSessionIds(body: HTMLElement, list: PluginBrowserSessionList): readonly string[] | undefined {
  return body.querySelector<StandardSidebar>(tag)?.visibleSessionIds(list);
}

function workspaceKey({ projectId, workspaceId }: PluginBrowserSessionList["workspace"]): string {
  return JSON.stringify([projectId, workspaceId]);
}

class StandardSidebar extends LitElement {
  static override properties = {
    context: { attribute: false }, messages: { attribute: false }, localization: { attribute: false }, uiStyles: { attribute: false },
    listReorder: { attribute: false }, collapsed: { attribute: false },
  };
  static override styles = panelStyles;

  declare context?: SidebarPanelContextV6;
  declare messages?: StandardSidebarMessages;
  declare localization?: PluginLocalization;
  declare uiStyles?: StylesheetIntegrationCapabilityV1;
  declare listReorder?: ListReorderCapabilityV1;
  private reorder?: Record<SidebarFocusTarget, SectionReorder>;
  private releaseStyles: (() => void) | undefined;
  private releaseLocalization: (() => void) | undefined;
  private binding: AbortController | undefined;
  private mountSignal?: AbortSignal;
  private projectId: string | undefined;
  private navigation: PluginBrowserNavigationRows | undefined;
  private live: PluginBrowserSessionList | undefined;
  private error = "";
  /** Desktop disclosure state belongs to this contribution across element mounts. */
  collapsed = new Set<SidebarFocusTarget>();
  private readonly expanded = new Set<string>();
  private archivedExpanded = false;
  private readonly selecting = new Set<Scope>();
  private readonly selected = new Set<string>();
  private readonly heights = readSectionHeights();
  private readonly measurements = { projects: minimumMeasurement, workspaces: minimumMeasurement };
  private observer: ResizeObserver | undefined;
  private observed: Element[] = [];
  private selectionKey: string | undefined;
  private scopeKey: string | undefined;
  private readonly reveal = new Set<"workspaces" | "sessions">();
  private readonly revealKeys = new Map<"workspaces" | "sessions", string>();
  private readonly openSections = new Set<"workspaces" | "sessions">();
  private sessionTreeCache?: {
    sessions: readonly PluginBrowserSession[];
    pinKey: string;
    branches: ReturnType<typeof sessionBranches>;
    attention?: ReturnType<typeof agentAttention>;
  };
  private focused: HTMLElement | undefined;

  override connectedCallback(): void {
    super.connectedCallback();
    if (typeof ResizeObserver !== "undefined") this.observer = new ResizeObserver(() => { this.measureSections(); });
    this.requestUpdate();
  }

  override disconnectedCallback(): void {
    this.binding?.abort();
    this.binding = undefined;
    this.releaseStyles?.();
    this.releaseStyles = undefined;
    this.releaseLocalization?.();
    this.releaseLocalization = undefined;
    this.observer?.disconnect();
    this.observer = undefined;
    this.observed = [];
    super.disconnectedCallback();
  }

  private focusedRowControl(): HTMLElement | undefined {
    // Walk the active shadow chain. The document may have focus in another panel.
    let active = this.ownerDocument.activeElement;
    while (active !== null && active !== this) active = active.shadowRoot?.activeElement ?? null;
    const control = active === this ? this.shadowRoot?.activeElement : null;
    return control instanceof HTMLElement ? control : undefined;
  }

  protected override willUpdate(): void {
    const context = this.context;
    if (!this.isConnected || context === undefined) return;
    this.focused = this.focusedRowControl();
    const mountSignal = context.helpers.mountSignal ?? context.helpers.signal;
    if (mountSignal.aborted) return;
    const listReorder = this.listReorder;
    if (this.reorder === undefined && listReorder !== undefined) {
      const create = (section: SidebarFocusTarget) => createSectionReorder(this, listReorder, section,
        (scope, move) => { this.run((signal) => this.context?.helpers.machine.order.move(scope, move, { signal })); });
      this.reorder = { projects: create("projects"), workspaces: create("workspaces"), sessions: create("sessions") };
    }
    if (this.binding === undefined || this.mountSignal !== mountSignal) {
      this.binding?.abort();
      this.binding = new AbortController();
      for (const section of sections) this.reorder?.[section].interaction.cancel();
      this.mountSignal = mountSignal;
      this.projectId = undefined;
      this.error = "";
      this.scopeKey = undefined;
      this.reveal.clear();
      this.revealKeys.clear();
      this.openSections.clear();
      const signal = AbortSignal.any([mountSignal, this.binding.signal]);
      const { machine } = context.helpers;
      machine.sessions.browser.subscribe((live) => { this.live = live; this.requestUpdate(); }, { signal });
      this.live = machine.sessions.browser.getSnapshot();
      void machine.order.load({ kind: "projects" }).catch(() => undefined);
    }
    const { machine } = context.helpers;
    this.navigation = machine.navigationRows.getSnapshot();
    const projectId = this.navigation.project?.id;
    if (this.projectId !== projectId) {
      this.projectId = projectId;
      if (projectId !== undefined) void machine.order.load({ kind: "workspaces", projectId }).catch(() => undefined);
    }
    const workspace = this.sessionList()?.workspace;
    const scopeKey = workspace === undefined ? undefined : workspaceKey(workspace);
    if (scopeKey !== this.scopeKey) {
      this.scopeKey = scopeKey;
      this.expanded.clear();
      this.selected.clear();
      this.selecting.clear();
      this.archivedExpanded = false;
      this.selectionKey = undefined;
      if (workspace !== undefined) void machine.order.load({ kind: "session-pins", ...workspace }).catch(() => undefined);
    }
    const list = this.sessionList();
    const sessions = list?.sessions ?? [];
    const branches = this.sessionTree(list).branches;
    if (this.selected.size > 0) {
      const loaded = new Set(sessions.map(({ id }) => id));
      for (const id of this.selected) if (!loaded.has(id)) this.selected.delete(id);
    }
    if (branches.archived.rows.length === 0) {
      this.archivedExpanded = false;
      this.closeSelection("archived");
    }
    if (!branches.current.rows.some(({ session }) => !session.archived)) this.closeSelection("current");
    for (const scope of this.selecting) {
      const rows = branches[scope].rows;
      const ids = new Set(rows.filter(({ session }) => belongsToSessionGroup(session, scope) && this.selected.has(session.id)).map(({ session }) => session.id));
      for (const id of includeHiddenAgentSelection(rows, this.expanded, ids, scope)) this.selected.add(id);
    }
    const selection = context.state.selectedSession;
    // A row can change archive state before the host commits replacement selection.
    const current = sessions.find((row) => row.id === selection?.id && row.archived === selection.archived);
    const branch = branches.archived.rows.some(({ session }) => session.id === current?.id) ? "archived" : "current";
    const key = current === undefined ? undefined : JSON.stringify([current.id, branch, current.archived]);
    if (this.selectionKey !== key) {
      this.selectionKey = key;
      if (branch === "archived") this.archivedExpanded = true;
      const parents = new Map(branches[branch].rows.map(({ session, agentParent }) => [session.id, agentParent]));
      const seen = new Set<string>();
      for (let id = current?.id; id !== undefined && !seen.has(id); id = parents.get(id)) {
        seen.add(id);
        const parent = parents.get(id);
        if (parent !== undefined) this.expanded.add(parent);
      }
    }
    const selectedWorkspace = context.state.selectedWorkspace;
    this.trackReveal("workspaces", selectedWorkspace === undefined ? undefined : JSON.stringify([selectedWorkspace.projectId, selectedWorkspace.id]));
    this.trackReveal("sessions", key === undefined ? undefined : JSON.stringify([scopeKey, key]));
  }

  private trackReveal(section: "workspaces" | "sessions", key: string | undefined): void {
    const open = !this.sectionCollapsed(section);
    if (key === undefined) {
      this.revealKeys.delete(section);
      this.reveal.delete(section);
    } else {
      if (key !== this.revealKeys.get(section) || (open && !this.openSections.has(section))) this.reveal.add(section);
      this.revealKeys.set(section, key);
    }
    if (open) this.openSections.add(section);
    else this.openSections.delete(section);
  }

  protected override updated(changed: PropertyValues<this>): void {
    if (!this.isConnected) return;
    if (changed.has("localization")) { this.releaseLocalization?.(); this.releaseLocalization = undefined; }
    if (changed.has("uiStyles")) { this.releaseStyles?.(); this.releaseStyles = undefined; }
    if (this.renderRoot instanceof ShadowRoot) this.releaseStyles ??= this.uiStyles?.registerRoot(this.renderRoot, { sharedUi: true });
    this.releaseLocalization ??= this.localization?.subscribe(() => { this.requestUpdate(); });
    if (this.focused?.isConnected === true && this.ownerDocument.activeElement === this.ownerDocument.body) {
      this.focused.focus({ preventScroll: true });
    }
    for (const section of this.reveal) {
      const row = this.widget(section)?.querySelector("[aria-current='true']");
      if (row === null || row === undefined) continue;
      row.scrollIntoView({ block: "nearest" });
      this.reveal.delete(section);
    }
    const widgets = sections.map((section) => this.widget(section)).filter((widget) => widget !== null);
    if (widgets.length === this.observed.length && widgets.every((widget, index) => widget === this.observed[index])) return;
    this.observer?.disconnect();
    for (const widget of widgets) this.observer?.observe(widget);
    this.observed = widgets;
  }

  private sessionList(): PluginBrowserSessionList | undefined {
    const workspace = this.context?.state.selectedWorkspace;
    return workspace !== undefined && this.live?.workspace.workspaceId === workspace.id && this.live.workspace.projectId === workspace.projectId ? this.live : undefined;
  }

  private sessionTree(list = this.sessionList()) {
    const pins = list === undefined ? undefined : this.context?.helpers.machine.order.ids({ kind: "session-pins", ...list.workspace });
    const sessions = list?.sessions ?? emptySessions;
    const pinKey = JSON.stringify(pins ?? []);
    const cache = this.sessionTreeCache;
    if (cache?.sessions === sessions && cache.pinKey === pinKey) return cache;
    return this.sessionTreeCache = { sessions, pinKey, branches: sessionBranches(sessions, pins ?? []) };
  }

  private report(error: unknown, signal: AbortSignal): void {
    if (signal.aborted) return;
    this.error = error instanceof Error ? error.message : String(error);
    this.requestUpdate();
  }

  private run(action: (signal: AbortSignal) => void | Promise<void>): void {
    const mount = this.mountSignal;
    const binding = this.binding;
    if (mount === undefined || binding === undefined) return;
    const signal = AbortSignal.any([mount, binding.signal]);
    if (signal.aborted) return;
    this.error = "";
    this.requestUpdate();
    void Promise.resolve().then(() => { signal.throwIfAborted(); return action(signal); }).catch((error: unknown) => { this.report(error, signal); });
  }

  private sessionCommand(command: PluginBrowserSessionCommand): void {
    const target = this.sessionList()?.workspace;
    const browser = this.context?.helpers.machine.sessions.browser;
    if (target !== undefined && browser !== undefined) this.run((signal) => browser.run(target, command, { signal }));
  }

  private sectionCollapsed(section: SidebarFocusTarget): boolean {
    const layout = this.context?.layout;
    return layout?.kind === "mobile" ? layout.expandedGroup !== section : this.collapsed.has(section);
  }

  visibleSessionIds(list: PluginBrowserSessionList): readonly string[] {
    if (this.sectionCollapsed("sessions")) return [];
    const scopeMatches = this.scopeKey === workspaceKey(list.workspace);
    return visibleCandidateIds(list.sessions, scopeMatches ? this.expanded : new Set(), scopeMatches && this.archivedExpanded);
  }

  private widget(section: SidebarFocusTarget): HTMLElement | null {
    return this.renderRoot.querySelector(`#navigation-${section}`);
  }

  async focusSection(target: SidebarFocusTarget = this.context?.state.selectedSession === undefined ? "projects" : "sessions"): Promise<boolean> {
    if (this.context?.layout?.kind !== "mobile" && this.collapsed.delete(target)) this.requestUpdate();
    await this.updateComplete;
    if (!this.isConnected || this.mountSignal?.aborted === true) return false;
    const section = this.widget(target);
    const element = section?.querySelector<HTMLElement>("[aria-current='true']")
      ?? section?.querySelector<HTMLElement>(".action-row")
      ?? section?.querySelector<HTMLElement>(".section-toggle");
    element?.focus({ preventScroll: true });
    element?.scrollIntoView({ block: "nearest" });
    return element !== undefined;
  }

  private keydown(event: KeyboardEvent, section: SidebarFocusTarget, activate: () => void): void {
    const row = event.currentTarget;
    if (event.target !== row || !(row instanceof HTMLElement) || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const rows = [...(this.widget(section)?.querySelectorAll<HTMLElement>(".action-row") ?? [])];
    const index = rows.indexOf(row);
    let next: HTMLElement | undefined;
    switch (event.key) {
      case "Enter": case " ": activate(); break;
      case "ArrowUp": next = rows[Math.max(0, index - 1)]; break;
      case "ArrowDown": next = rows[Math.min(index + 1, rows.length - 1)]; break;
      case "Home": next = rows[0]; break;
      case "End": next = rows.at(-1); break;
      case "ArrowLeft": case "ArrowRight": {
        const offset = event.key === "ArrowLeft" ? -1 : 1;
        this.context?.layout?.focusNeighbor(section, offset);
        break;
      }
      case "Escape": this.context?.layout?.cancelFocus(); break;
      default: return;
    }
    event.preventDefault();
    event.stopPropagation();
    next?.focus();
    next?.scrollIntoView({ block: "nearest" });
  }

  private headingKeydown(event: KeyboardEvent, section: SidebarFocusTarget): void {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const layout = this.context?.layout;
    switch (event.key) {
      case "ArrowLeft": case "ArrowRight":
        layout?.focusNeighbor(section, event.key === "ArrowLeft" ? -1 : 1);
        break;
      case "ArrowDown":
        if (this.sectionCollapsed(section)) return;
        this.widget(section)?.querySelector<HTMLElement>(".action-row")?.focus();
        break;
      case "Escape": layout?.cancelFocus(); break;
      default: return;
    }
    event.preventDefault();
    event.stopPropagation();
  }

  private measureSections(): void {
    const sessionsHeight = this.widget("sessions")?.getBoundingClientRect().height ?? MIN_SECTION_HEIGHT;
    for (const section of ["projects", "workspaces"] as const) {
      const height = this.widget(section)?.getBoundingClientRect().height ?? MIN_SECTION_HEIGHT;
      const maxHeight = Math.max(MIN_SECTION_HEIGHT, height + sessionsHeight - MIN_SECTION_HEIGHT);
      const previous = this.measurements[section];
      if (height === previous.height && maxHeight === previous.maxHeight) continue;
      this.measurements[section] = { height, maxHeight };
      this.requestUpdate();
    }
  }

  private setHeight(section: ResizableSection, height?: number): void {
    if (height !== undefined && !Number.isFinite(height)) return;
    this.heights[section] = height === undefined ? undefined : normalizeHeight(height);
    saveSectionHeights(this.heights);
    this.requestUpdate();
  }

  private renderResize(section: ResizableSection, title: string, text: StandardSidebarMessages) {
    const label = text.t("resize", { section: title });
    return html`<pi-web-sidebar-section-resize .label=${label} .hint=${text.t("resizeHint", { label })}
      .controls=${`navigation-${section}`} .measurement=${this.measurements[section]}
      .onResize=${(height: number) => { this.setHeight(section, height); }} .onReset=${() => { this.setHeight(section); }}
    ></pi-web-sidebar-section-resize>`;
  }

  private renderSection(section: SidebarFocusTarget, context: SidebarPanelContextV6, text: StandardSidebarMessages) {
    const { layout } = context;
    const mobile = layout?.kind === "mobile";
    const collapsed = this.sectionCollapsed(section);
    if (collapsed) this.reorder?.[section].bind(undefined, []);
    if (section === "workspaces" && this.navigation?.project?.workspaceSelectionVisible !== true) {
      this.reorder?.workspaces.bind(undefined, []);
      return nothing;
    }
    const title = text.t(section);
    const height = mobile || section === "sessions" || collapsed ? undefined : this.heights[section];
    const sessionRows = section === "sessions" ? this.sessionList()?.sessions ?? [] : [];
    const count = section === "projects" ? this.navigation?.projects.length ?? 0
      : section === "workspaces" ? this.navigation?.project?.workspaces.length ?? 0 : sessionRows.length;
    const unread = sessionRows.filter((row) => !row.archived && row.attention.unread).length;
    const workspace = context.state.selectedWorkspace;
    const workspaceSummary = workspace === undefined ? undefined : text.t("workspaceSummary", {
      label: workspace.isMain ? text.t("mainWorkspace", { label: workspace.label }) : workspace.label, path: workspace.path,
    });
    const summary = collapsed ? (section === "projects" ? context.state.selectedProject?.name
      : section === "workspaces" ? workspaceSummary
        : sessionRows.find((row) => row.id === context.state.selectedSession?.id)?.label) ?? text.t("noSelection") : undefined;
    const headingAction = section === "projects"
      ? this.headingAction(text.t("addProject"), "+", () => { this.run(() => context.helpers.browser.addProject()); })
      : section === "sessions" ? this.renderSessionControls(context, text, !collapsed && sessionRows.some((row) => !row.archived)) : this.renderWorkspaceCreation(context);
    return html`<section id=${`navigation-${section}`} data-ui-context=${section} data-collapsed=${collapsed}
      ?data-manual-size=${height !== undefined} style=${styleMap(height === undefined ? {} : { "--manual-height": `${String(height)}px` })}>
      <h2 class="ui-toolbar"><button class="ui-button ui-toolbar-title section-toggle ui-nav-section-toggle" aria-expanded=${!collapsed} aria-controls=${`rows-${section}`}
        @keydown=${(event: KeyboardEvent) => { this.headingKeydown(event, section); }}
        @click=${() => {
          if (mobile) { layout.toggleGroup(section); return; }
          if (!this.collapsed.delete(section)) this.collapsed.add(section);
          this.requestUpdate();
        }}>
        <shortcut-hint action=${`app.navigation.focus-${section}`}></shortcut-hint>
        <span class="section-title"><span class="section-name"><span class="section-chevron" aria-hidden="true">${collapsed ? "▸" : "▾"}</span> ${title}</span>
        ${summary === undefined ? nothing : html`<small class="section-selected" dir="auto" title=${summary}>${summary}</small>`}</span>
      </button><span class="ui-toolbar-group">
        ${unread === 0 ? nothing : html`<small class="section-unread" title=${text.t("unreadCount", { count: unread })}>${text.t("unreadCount", { count: unread })}</small>`}
        <small class="section-count">${this.localization?.number(count) ?? count}</small>${headingAction}
      </span></h2>
      <span class="list-reorder-status" role="status">${this.reorder?.[section].interaction.announcement}</span>
      <div id=${`rows-${section}`} class="list-body ui-nav-list" ?hidden=${collapsed}
        aria-busy=${!collapsed && (section === "projects" ? this.navigation?.loadingProjects === true || this.navigation?.project?.loadingWorkspaces === true
          : section === "workspaces" ? this.navigation?.project?.loadingWorkspaces === true : this.sessionList()?.loading === true)}>
        ${collapsed ? nothing : section === "projects" ? this.renderProjects(context, text)
          : section === "workspaces" ? this.renderWorkspaces(context, text) : this.renderSessions(context, text)}
      </div>
    </section>${!mobile && section !== "sessions" && !collapsed ? this.renderResize(section, title, text) : nothing}`;
  }

  private headingAction(label: string, icon: string, action: () => void, pressed?: boolean, shortcut?: string) {
    return html`<button class="ui-button ui-button--icon" title=${label} aria-label=${label} aria-pressed=${pressed ?? nothing} @click=${action}>${icon}${shortcut === undefined ? nothing : html`<shortcut-hint action=${shortcut}></shortcut-hint>`}</button>`;
  }

  private renderProjects(context: SidebarPanelContextV6, text: StandardSidebarMessages) {
    const scope = { kind: "projects" } as const;
    const ids = context.helpers.machine.order.ids(scope);
    const rows = orderedRows(this.navigation?.projects ?? [], ids);
    this.reorder?.projects.bind(ids === undefined ? undefined : scope, rows.map(({ id, name }) => ({ id, label: name })));
    const loading = this.navigation?.project?.loadingWorkspaces === true ? text.t("openingProject")
      : this.navigation?.loadingProjects === true ? text.t("loading") : undefined;
    return html`${loading === undefined ? nothing : html`<p class="list-status" role="status">${loading}</p>`}
      ${repeat(rows, (row) => row.id, (row) => {
        const target = { kind: "project", projectId: row.id } as const;
        return this.renderRow("projects", context, text, target, row.name, row.path, row.id === context.state.selectedProject?.id,
          () => { this.run((signal) => context.helpers.machine.navigationRows.open(target, { signal })); }, { attention: row.attention, reorderId: row.id });
      })}`;
  }

  private renderWorkspaces(context: SidebarPanelContextV6, text: StandardSidebarMessages) {
    const project = this.navigation?.project;
    if (project === undefined) return nothing;
    if (project.loadingWorkspaces) {
      this.reorder?.workspaces.bind(undefined, []);
      return html`<p class="list-status" role="status">${text.t("loading")}</p>`;
    }
    const { id: projectId } = project;
    const { navigationRows, order } = context.helpers.machine;
    const scope = { kind: "workspaces", projectId } as const;
    const ids = order.ids(scope);
    const rows = orderedRows(project.workspaces, ids);
    this.reorder?.workspaces.bind(ids === undefined ? undefined : scope, rows);
    return repeat(rows, (row) => row.id, (row) => {
      const target = { kind: "workspace", projectId, workspaceId: row.id } as const;
      const label = row.isMain ? text.t("mainWorkspace", { label: row.label }) : row.label;
      return this.renderRow("workspaces", context, text, target, label, undefined, row.id === context.state.selectedWorkspace?.id,
        () => { this.run((signal) => navigationRows.open(target, { signal })); },
        { attention: row.attention, removalStatus: row.removalStatus, reorderId: row.id });
    });
  }

  private renderWorkspaceCreation({ state, helpers }: SidebarPanelContextV6) {
    const projectId = state.selectedProject?.id;
    if (projectId === undefined) return nothing;
    const { navigationRows } = helpers.machine;
    const action = navigationRows.workspaceCreation(projectId);
    if (action === undefined) return nothing;
    return this.headingAction(action.title, "+", () => {
      this.run((signal) => navigationRows.createWorkspace(projectId, action.id, { signal }));
    });
  }

  private renderSessionControls(context: SidebarPanelContextV6, text: StandardSidebarMessages, showSelection: boolean) {
    const workspace = context.state.selectedWorkspace;
    const start = text.t((this.sessionList()?.startingCount ?? 0) > 0 ? "startAnother" : "start");
    return html`
      ${showSelection ? this.headingAction(text.t(this.selecting.has("current") ? "closeCurrent" : "selectCurrent"), "☑", () => { this.toggleSelection("current"); }, this.selecting.has("current")) : nothing}
      <button class="ui-button" title=${text.t("cleanupPreview")} @click=${() => { this.run(() => context.helpers.browser.openSessionCleanup()); }}>${text.t("cleanup")}<shortcut-hint action="app.sessions.cleanup"></shortcut-hint></button>
      <button class="ui-button ui-button--icon" title=${start} aria-label=${start} ?disabled=${workspace === undefined} @click=${() => {
        if (workspace !== undefined) this.run((signal) => context.helpers.machine.navigationRows.startSession({ projectId: workspace.projectId, workspaceId: workspace.id }, { signal }));
      }}>+<shortcut-hint action="core:session.start"></shortcut-hint></button>`;
  }

  private closeSelection(scope: Scope): void {
    if (!this.selecting.delete(scope)) return;
    for (const row of this.sessionList()?.sessions ?? []) if (belongsToSessionGroup(row, scope)) this.selected.delete(row.id);
  }

  private toggleSelection(scope: Scope): void {
    if (this.selecting.has(scope)) this.closeSelection(scope);
    else {
      this.selecting.add(scope);
      const rows = this.sessionTree().branches[scope].rows;
      const visible = visibleSessions(rows, this.expanded).filter(({ session }) => belongsToSessionGroup(session, scope));
      const only = visible.length === 1 ? visible[0] : undefined;
      if (only !== undefined) this.toggleSession(only.session.id, scope, rows);
    }
    this.requestUpdate();
  }

  private renderBulk(scope: Scope, rows: readonly PluginBrowserSession[], text: StandardSidebarMessages) {
    if (!this.selecting.has(scope)) return nothing;
    const eligible = rows.filter((row) => belongsToSessionGroup(row, scope));
    const selected = eligible.filter(({ id }) => this.selected.has(id));
    const ids = selected.map(({ id }) => id);
    const unreadIds = selected.filter(({ attention }) => attention.unread).map(({ id }) => id);
    const archivableIds = selected.filter(({ persistence }) => persistence === "persisted").map(({ id }) => id);
    const count = ids.length;
    const mutate = (kind: "archive" | "delete-archived", sessionIds: string[]) => {
      for (const id of sessionIds) this.selected.delete(id);
      this.sessionCommand({ kind, sessionIds });
    };
    return html`<div class="ui-toolbar bulk-toolbar">
      <button class="ui-button" ?disabled=${eligible.length === 0} @click=${() => {
        for (const { id } of eligible) { if (count === 0) this.selected.add(id); else this.selected.delete(id); }
        this.requestUpdate();
      }}>${count === 0 ? text.t("selectAll") : text.t("clearSelected", { count })}</button>
      ${scope === "current" ? html`
        <button class="ui-button" ?disabled=${archivableIds.length === 0} @click=${() => { mutate("archive", archivableIds); }}>${text.t("archive")}</button>
        <button class="ui-button" ?disabled=${unreadIds.length === 0} @click=${() => { this.sessionCommand({ kind: "mark-read", sessionIds: unreadIds }); }}>${text.t("markRead")}</button>`
        : html`<button class="ui-button danger" ?disabled=${count === 0} @click=${() => {
          if (window.confirm(text.t("confirmDelete", { count }))) mutate("delete-archived", ids);
        }}>${text.t("delete")}</button>`}
    </div>`;
  }

  private renderSessions(context: SidebarPanelContextV6, text: StandardSidebarMessages) {
    const list = this.sessionList();
    if (list === undefined) {
      this.reorder?.sessions.bind(undefined, []);
      return nothing;
    }
    const pinScope = { kind: "session-pins", ...list.workspace } as const;
    const pins = context.helpers.machine.order.ids(pinScope);
    const tree = this.sessionTree(list);
    const { current, archived } = tree.branches;
    const roots = current.rows.slice(0, current.pinnedCount).filter(({ depth }) => depth === 0).map(({ session }) => session);
    this.reorder?.sessions.bind(pins === undefined || this.selecting.size > 0 ? undefined : pinScope, roots);
    const groups = (scope: Scope, branch: typeof current) => {
      const pinned = new Set(branch.rows.slice(0, branch.pinnedCount).map(({ session }) => session.id));
      const visible = visibleSessions(branch.rows, this.expanded);
      const attention = scope === "current" ? (tree.attention ??= agentAttention(branch.rows)) : undefined;
      let groupId: string | undefined;
      return html`${this.renderBulk(scope, branch.rows.map(({ session }) => session), text)}
        ${scope === "current" && list.loading === true ? html`<p class="list-status" role="status">${text.t("loadingSessions")}</p>` : nothing}
        ${scope === "current" && list.startingCount > 0 ? html`<div class="pending-session list-status" role="status">
          <span><span class="activity-indicator sending" aria-hidden="true"></span> ${text.t("starting", { count: list.startingCount })}</span>
          <small>${text.t("waiting", { count: list.startingCount })}</small>
        </div>` : nothing}
        ${repeat(visible, ({ session }) => session.id, ({ session, depth, agentOffset, missingParent }, index) => {
          if (depth === 0) groupId = pinned.has(session.id) && this.reorder?.sessions.row(session.id) !== undefined ? session.id : undefined;
          const count = branch.agentCounts.get(session.id) ?? 0;
          const expanded = this.expanded.has(session.id);
          const previous = visible[index - 1];
          const group = pinned.has(session.id) ? "pinned" : "recent";
          const showGroup = scope === "current" && branch.pinnedCount > 0 && (index === 0 || (previous !== undefined && pinned.has(previous.session.id) && group === "recent"));
          const checked = this.selecting.has(scope) && belongsToSessionGroup(session, scope);
          const childAttention = expanded ? undefined : attention?.get(session.id);
          const state = session.creation === "active" ? "creating" : session.creation === "error" ? "error"
            : session.archived ? "archived" : session.persistence === "transient" ? "new" : "other";
          return html`${showGroup ? html`<h3>${text.t(group)}</h3>` : nothing}
            ${this.renderRow("sessions", context, text, { kind: "session", ...list.workspace, sessionId: session.id }, session.label,
              text.t("sessionMeta", { state, count: session.messageCount }), session.id === context.state.selectedSession?.id,
              () => { if (checked) this.toggleSession(session.id, scope, branch.rows); else this.sessionCommand({ kind: "open", sessionId: session.id }); },
              { session, depth, agentOffset, missingParent, checked, expanded: count > 0 ? expanded : undefined, reorderId: session.id, reorderGroupId: groupId })}
            ${count > 0 ? html`<button class="ui-button agent-toggle ui-nav-row-disclosure" data-reorder-group-id=${groupId ?? nothing} aria-expanded=${expanded} style=${styleMap(treeIndent(depth, agentOffset))}
              @click=${() => { if (!this.expanded.delete(session.id)) this.expanded.add(session.id); this.requestUpdate(); }}>
              <span class="agent-toggle-label"><span aria-hidden="true">${expanded ? "▾" : "▸"}</span> ${text.t("agentSubsessions", { count })}</span>
              ${childAttention === undefined ? nothing : this.renderAttention(childAttention, text, true)}</button>` : nothing}`;
        })}${scope === "current" && branch.pinnedCount > 0 && visible.every(({ session }) => pinned.has(session.id))
          ? html`<h3>${text.t("recent")}</h3>` : nothing}`;
    };
    return html`${groups("current", current)}${archived.rows.length === 0 ? nothing : html`
      <h3 class="ui-toolbar"><button class="ui-button ui-toolbar-title section-toggle ui-nav-section-toggle" aria-expanded=${this.archivedExpanded} @click=${() => {
        this.archivedExpanded = !this.archivedExpanded;
        if (!this.archivedExpanded) {
          if (this.selecting.has("archived")) this.toggleSelection("archived");
          const sessionId = context.state.selectedSession?.id;
          if (sessionId !== undefined) this.sessionCommand({ kind: "deselect-archived", sessionId });
        }
        this.requestUpdate();
      }}><span class="section-name"><span class="section-chevron" aria-hidden="true">${this.archivedExpanded ? "▾" : "▸"}</span> ${text.t("archived")} (${this.localization?.number(archived.rows.length) ?? archived.rows.length})</span></button>
      ${this.archivedExpanded ? this.headingAction(text.t(this.selecting.has("archived") ? "closeArchived" : "selectArchived"), "☑", () => { this.toggleSelection("archived"); }, this.selecting.has("archived")) : nothing}</h3>
      ${this.archivedExpanded ? groups("archived", archived) : nothing}`}`;
  }

  private toggleSession(id: string, scope: Scope, rows = this.sessionTree().branches[scope].rows): void {
    const remove = this.selected.has(id);
    for (const member of includeHiddenAgentSelection(rows, this.expanded, new Set([id]), scope)) {
      if (remove) this.selected.delete(member);
      else this.selected.add(member);
    }
    this.requestUpdate();
  }

  private renderAttention(attention: { activity: PluginBrowserSession["attention"]["activity"] | "terminal"; unread: boolean }, text: StandardSidebarMessages, child = false, interventionWork?: "session" | "terminal") {
    const { activity, unread } = attention;
    const activityClass = activity === "needs-input" ? "intervention-required" : activity === "working" ? "session" : activity;
    const hint = activity === "idle" ? undefined : text.t(activity === "needs-input" ? "needsInput"
      : child ? activity === "sending" ? "sendingSubsession" : "activeSubsessions" : activity);
    const unreadLabel = unread ? text.t(child ? "unreadSubsession" : "unread") : undefined;
    if (hint === undefined) return unreadLabel === undefined ? nothing
      : html`<span class="activity-indicator unread" role="img" aria-label=${unreadLabel} title=${unreadLabel}></span>`;
    const mark = `activity-indicator ${activityClass}${interventionWork === undefined ? "" : " with-work"}`;
    const work = interventionWork === undefined ? nothing : html`<span class=${`activity-indicator ${interventionWork}`} aria-hidden="true"></span>`;
    if (unreadLabel === undefined) return html`<span class=${mark} role="img" aria-label=${hint} title=${hint}>${work}</span>`;
    const label = `${unreadLabel} · ${hint}`;
    return html`<span class=${interventionWork === undefined ? "unread-ring" : "unread-ring with-intervention-work"} role="img" aria-label=${label} title=${label}>
      <span class=${mark} aria-hidden="true">${work}</span></span>`;
  }

  private renderRow(section: SidebarFocusTarget, context: SidebarPanelContextV6, text: StandardSidebarMessages,
    target: PluginNavigationRowTarget, label: string, detail: string | undefined, current: boolean, activate: () => void,
    options?: { session?: PluginBrowserSession; depth?: number; agentOffset?: number; missingParent?: boolean; checked?: boolean; expanded?: boolean | undefined;
      attention?: PluginNavigationRowAttention; removalStatus?: "removing" | "failed" | undefined;
      reorderId?: string; reorderGroupId?: string | undefined }) {
    const reorder = this.reorder?.[section];
    const reorderId = options?.reorderId;
    const reorderRow: ReorderRow | undefined = reorderId === undefined ? undefined : reorder?.row(reorderId);
    const rollup = options?.attention;
    const activity = options?.session?.attention.activity ?? (rollup?.needsInput === true ? "needs-input" : rollup?.work === "session" ? "working" : rollup?.work ?? "idle");
    const unread = options?.session?.attention.unread ?? rollup?.unread ?? false;
    const labels = target.kind === "project" ? [] : context.helpers.machine.navigationRows.currentLabels(target);
    const session = options?.session;
    const busy = session?.busy === true || rollup?.busy === true || options?.removalStatus === "removing";
    const work = activity === "needs-input" && rollup?.work !== undefined && rollup.work !== "idle" ? rollup.work : undefined;
    const indicator = this.renderAttention({ activity, unread }, text, false, work);
    const needsInput = activity === "needs-input";
    const selecting = options?.checked === true;
    const selected = selecting && session !== undefined && this.selected.has(session.id);
    const name = text.t("actions", { label });
    return html`<div class=${`action-row ui-nav-row${current ? " selected" : ""}${session !== undefined && needsInput ? " intervention-required" : ""} ${reorderRow === undefined ? "" : reorder?.interaction.rowClass(reorderRow.id) ?? ""}`}
      tabindex="0" data-current=${current} data-reorder-id=${reorderRow?.id ?? nothing}
      data-reorder-group-id=${options?.reorderGroupId ?? nothing} data-reorderable=${reorderRow !== undefined}
      @pointerdown=${(event: PointerEvent) => { if (reorderRow !== undefined) reorder?.interaction.begin(event, reorderRow); }}
      @lostpointercapture=${(event: PointerEvent) => { reorder?.interaction.handleLostPointerCapture(event); }}
      @contextmenu=${(event: MouseEvent) => { if (reorder?.interaction.draggingId !== undefined) event.preventDefault(); }}
      data-activity=${needsInput ? "intervention-required" : activity === "working" ? "session" : activity} data-unread=${unread}
      data-busy=${busy} data-archived=${session?.archived ?? nothing} data-expanded=${options?.expanded ?? nothing}
      data-selecting=${session === undefined ? nothing : selecting} data-selected=${session === undefined ? nothing : selected}
      aria-current=${current ? "true" : nothing} style=${styleMap(treeIndent(options?.depth, options?.agentOffset))}
      @keydown=${(event: KeyboardEvent) => { this.keydown(event, section, activate); }}
      @click=${(event: MouseEvent) => {
        if (reorder?.interaction.consumeClick() === true) { event.preventDefault(); event.stopPropagation(); return; }
        if (event.composedPath().some((node) => node instanceof Element && node.matches(interactiveRowContent))) return;
        activate();
      }}>
      <div class="action-main ui-nav-row-main">
        <span class="row-indicator ui-nav-row-leading">${indicator}</span>
        ${selecting ? html`<input type="checkbox" aria-label=${text.t("selectSession", { label })}
          .checked=${selected} @change=${activate}>` : nothing}
        <span class="row-text"><span class="row-title"><span class="ui-nav-row-label" title=${label}><bdi>${options?.missingParent === true
          ? html`<span class="orphan-marker" role="img" title=${text.t("missingParent")} aria-label=${text.t("unavailableParent")}>↳ </span>`
          : (options?.depth ?? 0) > 0 ? html`<span aria-hidden="true">↳ </span>` : nothing}${label}</bdi></span>
        ${(options?.depth ?? 0) > 2 ? html`<span class="depth-badge">${text.t("depth", { count: options?.depth ?? 0 })}</span>` : nothing}
        ${options?.removalStatus === undefined ? nothing : html`<small class="removal-status" data-status=${options.removalStatus} role="status">${text.t(options.removalStatus === "failed" ? "removalFailed" : "removing")}</small>`}</span>
        ${detail === undefined && labels.length === 0 ? nothing : html`<small class="ui-nav-row-meta">
          ${detail === undefined ? nothing : html`<bdi dir=${session === undefined ? "ltr" : "auto"}>${session !== undefined && needsInput ? html`${text.t("needsInput")} · ` : nothing}${detail}</bdi>`}
          ${detail !== undefined && labels.length > 0 ? html`<span aria-hidden="true">·</span>` : nothing}
          ${labels.length === 0 ? nothing : html`<span class="row-labels">${labels}</span>`}
        </small>`}</span>
      </div>
      <button class="ui-button ui-button--icon ui-nav-row-actions ui-nav-row-action ui-popup-trigger" aria-expanded="false" aria-label=${name} title=${name}
        @click=${(event: MouseEvent) => {
          const anchor = event.currentTarget;
          const signal = this.mountSignal;
          if (anchor instanceof HTMLButtonElement && signal !== undefined && !signal.aborted) {
            try { context.helpers.machine.navigationRows.openActions(target, anchor, { signal, order: "host" }); }
            catch (error) { this.report(error, signal); }
          }
        }}>⋯</button>
    </div>`;
  }

  protected override render() {
    const { context, messages: text } = this;
    if (context === undefined || text === undefined || this.mountSignal?.aborted === true) return nothing;
    return html`${this.error === "" ? nothing : html`<p class="list-error" role="alert">${text.t("error", { error: this.error })}</p>`}
      <div class="navigation-sections" ?data-mobile=${context.layout?.kind === "mobile"}>${sections.map((section) => this.renderSection(section, context, text))}</div>`;
  }
}

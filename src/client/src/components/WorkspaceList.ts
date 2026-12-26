import { LocalizationController, localization } from "../localization/browser";
import { projectWorkspaceMessages as messages } from "../projectWorkspaceMessages";
import { stylesheetIntegrationCapability } from "../plugins/styles";
import { LitElement, html, nothing, type PropertyValues, type TemplateResult } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { repeat } from "lit/directives/repeat.js";
import { trustApi } from "../api";
import type { Workspace } from "../api";
import { CORE_STATUS_FLAGS, type MachineStatusSnapshot } from "../../../shared/machineStatus";
import { renderCopyIdAction } from "./copyIdAction";
import { workspacePathCopyTarget } from "../navigationCopy";
import { DetailCopyController } from "./detailCopy";
import type { WorkspaceLabelItem } from "../plugins/types";
import { canDeleteWorkspace, workspaceRemovalActionLabel, type WorkspaceRemovalStatuses } from "../workspaceDeletion";
import { createActionMenuController } from "./actionMenu";
import { hasStatusUnread, renderActionActivityIndicator, statusActivityKind, statusWorkKind } from "./activityBadge";
import type { KeyboardNavigableSection } from "./navigationFocus";
import { activateSelectableRow, focusSelectedOrFirstSelectableRow, handleSelectableRowKeyboard } from "./selectableRow";
import { listStyles } from "./shared";
import { sidebarListStyles } from "./sidebarListStyles";
import { ListReorderController } from "./listReorderController";
import type { DropPosition } from "./listReorder";
import { renderWorkspaceLabelInlineItems } from "./workspaceLabel";

import { renderTrustMenuControl, type TrustMenuState } from "./trustMenuControl";

@customElement("workspace-list")
export class WorkspaceList extends LitElement implements KeyboardNavigableSection {
  constructor() {
    super();
    stylesheetIntegrationCapability.createController(this);
    new LocalizationController(this);
  }

  @property({ attribute: false }) workspaces: Workspace[] = [];
  @property({ attribute: false }) actionsFor?: string;
  @property({ attribute: false }) selected?: Workspace;
  /** Machine the listed workspaces belong to; targets the trust API. */
  @property({ attribute: false }) machineId = "local";
  @property({ attribute: false }) projectId = "";
  @property({ type: Boolean, reflect: true }) collapsible = false;
  @property({ type: Boolean, reflect: true }) collapsed = false;
  @property({ attribute: false }) workspaceLabelItems: (workspace: Workspace) => WorkspaceLabelItem[] = () => [];
  /** Status tree of the machine these workspaces belong to; absent means no indicators. */
  @property({ attribute: false }) statusSnapshot: MachineStatusSnapshot | undefined;
  @property({ attribute: false }) workspaceRemovalStatuses: WorkspaceRemovalStatuses = new Map();
  @property({ attribute: false }) createAction?: Pick<import("../actions").AppAction, "title" | "run">;
  @property({ attribute: false }) onSelect?: (workspace: Workspace) => void;
  @property({ attribute: false }) onDelete?: (workspace: Workspace) => void;
  @property({ attribute: false }) onViewRemovalOutput?: (workspace: Workspace) => void;
  @property({ attribute: false }) onMove?: (workspace: Workspace, direction: -1 | 1) => void;
  @property({ attribute: false }) onReorder?: ((workspace: Workspace, neighbor: Workspace, position: DropPosition) => void) | undefined;
  @property({ attribute: false }) onToggleCollapsed?: () => void;
  @property({ attribute: false }) onFocusPreviousSection?: () => void | Promise<void>;
  @property({ attribute: false }) onFocusNextSection?: () => void | Promise<void>;
  @property({ attribute: false }) onCancelKeyboardNavigation?: () => void | Promise<void>;
  @state() private openMenuWorkspaceId: string | undefined;
  readonly actionMenu = createActionMenuController(this, () => {
    if (this.openMenuWorkspaceId === undefined) return undefined;
    const row = [...this.renderRoot.querySelectorAll<HTMLElement>("[data-workspace-id]")].find((item) => item.dataset["workspaceId"] === this.openMenuWorkspaceId);
    return row?.querySelector<HTMLElement>(".action-menu-toggle") ?? undefined;
  }, () => { this.openMenuWorkspaceId = undefined; });
  private readonly detailCopy = new DetailCopyController(this);
  @state() private trustByWorkspaceId: Record<string, TrustMenuState> = {};

  private readonly reorder: ListReorderController<Workspace> = new ListReorderController<Workspace>(this, {
    items: () => this.workspaces,
    enabled: () => this.onReorder !== undefined && !this.collapsed,
    onDrop: (workspace, neighbor, position) => { this.onReorder?.(workspace, neighbor, position); },
    onStart: () => { this.openMenuWorkspaceId = undefined; },
    label: workspacePrimaryLabel,
  });
  private reorderMembership = "";

  private focusedControl: HTMLElement | undefined;
  private focusAfterReorder: HTMLElement | undefined;

  protected override willUpdate(changed: PropertyValues<this>): void {
    if (changed.has("workspaces")) this.focusAfterReorder = this.focusedControl;
    const membership = JSON.stringify(this.workspaces.map(({ id, projectId }) => [id, projectId]));
    if (membership !== this.reorderMembership || changed.has("machineId") || changed.has("projectId") || this.collapsed || this.onReorder === undefined) this.reorder.cancel();
    this.reorderMembership = membership;
  }

  protected override updated(changed: PropertyValues<this>): void {
    if (this.actionsFor !== undefined && changed.has("actionsFor")) {
      const workspace = this.workspaces.find(({ id }) => id === this.actionsFor);
      if (workspace !== undefined) void this.loadTrust(workspace);
    }
    if (changed.has("workspaces") && this.focusAfterReorder?.isConnected === true) {
      const control = this.focusAfterReorder;
      const target = control instanceof HTMLButtonElement && control.disabled
        ? control.closest(".ui-menu--grouped")?.querySelector<HTMLElement>("button[data-move]:not(:disabled)")
        : control;
      target?.focus({ preventScroll: true });
    }
    this.focusAfterReorder = undefined;
    if (changed.has("workspaces") && this.openMenuWorkspaceId !== undefined && !this.workspaces.some((workspace) => workspace.id === this.openMenuWorkspaceId)) this.openMenuWorkspaceId = undefined;
    if (changed.has("collapsed") && this.collapsed) this.openMenuWorkspaceId = undefined;
    if (this.shouldRevealSelectedRow(changed)) this.scrollSelectedIntoView();
  }

  /**
   * Positive reveal triggers only: topology refreshes replace `workspaces`
   * with a new array for the same selection and must never re-scroll. Reveal
   * the selected row only when the selection moves to a different row (first
   * render with a selection included) or when the section expands.
   */
  private shouldRevealSelectedRow(changed: PropertyValues<this>): boolean {
    if (this.collapsed) return false;
    if (changed.has("collapsed")) return true;
    return changed.has("selected") && changed.get("selected")?.id !== this.selected?.id;
  }

  async focusSelectedOrFirst(): Promise<boolean> {
    await this.updateComplete;
    return focusSelectedOrFirstSelectableRow(this.renderRoot, { fallbackSelector: ".section-toggle" });
  }

  override render() {
    if (this.actionsFor !== undefined) {
      const index = this.workspaces.findIndex(({ id }) => id === this.actionsFor);
      const workspace = this.workspaces[index];
      return workspace === undefined ? nothing : html`<div class="ui-menu--grouped" data-ui-context="workspace-actions"
        @focusin=${(event: FocusEvent) => { this.focusedControl = event.target instanceof HTMLElement ? event.target : undefined; }}
        @focusout=${() => { this.focusedControl = undefined; }}>
        ${this.renderWorkspaceActionGroups(workspacePrimaryLabel(workspace), this.workspaceLabelItems(workspace), workspace, index)}
      </div>`;
    }
    return html`
      <section data-ui-context="workspaces" data-collapsed=${String(this.collapsed)}>
        <h2 class="ui-toolbar">
          ${this.renderHeading()}
          ${this.createAction === undefined ? null : html`<span class="ui-toolbar-group"><button type="button" class="ui-button ui-button--icon" title=${this.createAction.title} aria-label=${this.createAction.title} @click=${() => { void this.createAction?.run(); }}>+</button></span>`}
        </h2>
        ${this.collapsed ? null : html`
          <div class="list-body ui-nav-list">
            ${repeat(this.workspaces, (workspace) => workspace.id, (workspace, index) => {
              const label = workspacePrimaryLabel(workspace);
              const items = this.workspaceLabelItems(workspace);
              const flags = this.statusSnapshot?.workspaces[workspace.id];
              const kind = statusActivityKind(flags);
              const unread = hasStatusUnread(flags);
              const current = this.selected?.id === workspace.id;
              return html`
                <div
                  class=${`action-row workspace-row ui-nav-row ${current ? "selected" : ""} ${this.reorder.rowClass(workspace.id)}`}
                  data-current=${String(current)}
                  aria-current=${current ? "true" : nothing}
                  data-activity=${kind ?? "idle"}
                  data-busy=${String(flags?.[CORE_STATUS_FLAGS.working] === true || this.isDeleting(workspace))}
                  data-unread=${String(unread)}
                  tabindex="0"
                  data-workspace-id=${workspace.id}
                  data-reorder-id=${this.onReorder === undefined ? nothing : workspace.id}
                  data-reorderable=${String(this.onReorder !== undefined)}
                  @pointerdown=${(event: PointerEvent) => { this.reorder.begin(event, workspace); }}
                  @lostpointercapture=${(event: PointerEvent) => { this.reorder.handleLostPointerCapture(event); }}
                  @contextmenu=${(event: MouseEvent) => { if (this.reorder.draggingId !== undefined) event.preventDefault(); }}
                  @focusin=${(event: FocusEvent) => { this.focusedControl = event.target instanceof HTMLElement ? event.target : undefined; }}
                  @focusout=${() => { this.focusedControl = undefined; }}
                  title=${label}
                  @click=${(event: MouseEvent) => {
                    if (this.reorder.consumeClick()) { event.preventDefault(); event.stopPropagation(); return; }
                    activateSelectableRow(event, () => this.onSelect?.(workspace));
                  }}
                  @keydown=${(event: KeyboardEvent) => { this.handleWorkspaceKeydown(event, workspace); }}
                >
                  <div class="action-main ui-nav-row-main">
                    ${this.renderWorkspaceMain(label, items, workspace, kind, unread, statusWorkKind(flags))}
                  </div>
                  ${this.renderWorkspaceMenu(label, items, workspace, index)}
                </div>
              `;
            })}
          </div>
        `}
        <div class="list-reorder-status" role="status">${this.reorder.announcement}</div>
      </section>
    `;
  }

  private renderHeading() {
    if (!this.collapsible) return html`<span class="ui-toolbar-title">${messages.t("workspaces")}</span>`;
    const selectedSummary = this.selected === undefined ? messages.t("noWorkspace") : messages.t("workspaceSummary", { label: workspacePrimaryLabel(this.selected), path: this.selected.path });
    const selectedTitle = this.selected?.path ?? selectedSummary;
    return html`<button class="ui-button ui-toolbar-title section-toggle ui-nav-section-toggle" aria-expanded=${String(!this.collapsed)} @click=${() => { this.onToggleCollapsed?.(); }}><shortcut-hint action="app.navigation.focus-workspaces"></shortcut-hint><span class="section-title"><span class="section-name">${this.collapsed ? "▸" : "▾"} ${messages.t("workspaces")}</span>${this.collapsed ? html`<small class="section-selected" title=${selectedTitle}>${selectedSummary}</small>` : null}</span><small class="section-count">${localization.number(this.workspaces.length)}</small></button>`;
  }

  private renderActivity(kind: ReturnType<typeof statusActivityKind>, unread: boolean, workKind: ReturnType<typeof statusWorkKind>): TemplateResult | undefined {
    const unreadLabel = unread ? messages.t("workspaceUnread") : undefined;
    return renderActionActivityIndicator(kind, workKind === "terminal" ? messages.t("workspaceTerminal") : messages.t("workspaceActive"), unreadLabel, workKind);
  }

  private renderWorkspaceMain(label: string, items: WorkspaceLabelItem[], workspace: Workspace, kind: ReturnType<typeof statusActivityKind>, unread: boolean, workKind: ReturnType<typeof statusWorkKind>): TemplateResult {
    const removalFailed = this.workspaceRemovalStatuses.get(workspace.id) === "failed";
    const removalStatus = removalFailed ? messages.t("removalFailed") : this.isDeleting(workspace) ? messages.t("removing") : nothing;
    return html`
      <span class="workspace-primary">
        <span class="workspace-primary-label ui-nav-row-label">${label}</span>
        <span class=${removalFailed ? "workspace-status workspace-status--failed" : "workspace-status"} role="status">${removalStatus}</span>
      </span>
      ${items.length === 0 ? null : html`
        <small class="workspace-secondary ui-nav-row-meta">
          <span class="workspace-label">${renderWorkspaceLabelInlineItems(items)}</span>
        </small>
      `}
      ${this.renderActivity(kind, unread, workKind)}
    `;
  }

  private renderWorkspaceMenu(label: string, items: WorkspaceLabelItem[], workspace: Workspace, index: number): TemplateResult {
    const open = this.openMenuWorkspaceId === workspace.id;
    const menuId = workspaceMenuId(workspace.id);
    return html`
      <div class="action-menu ui-nav-row-actions">
        <button
          class="ui-button ui-button--icon action-menu-toggle ui-nav-row-action ui-popup-trigger"
          title=${messages.t("workspaceActions")}
          aria-label=${messages.t("detailsFor", { label })}
          aria-expanded=${String(open)}
          aria-controls=${menuId}
          @click=${(event: MouseEvent) => { event.stopPropagation(); this.toggleMenu(workspace.id); }}
        >⋯</button>
        ${open ? html`
          <div popover="auto" class="action-menu-panel workspace-menu-panel ui-menu ui-menu--grouped ui-nav-row-menu ui-popup-panel" data-ui-context="workspace-actions" id=${menuId} @click=${(event: MouseEvent) => { event.stopPropagation(); }}>
            ${this.renderWorkspaceActionGroups(label, items, workspace, index)}
          </div>
        ` : null}
      </div>
    `;
  }

  private renderWorkspaceActionGroups(label: string, items: WorkspaceLabelItem[], workspace: Workspace, index: number) {
    return html`
      ${this.renderWorkspaceActions(workspace, index)}
      ${this.renderTrustToggle(workspace)}
      <div class="ui-menu-group" data-menu-group="details">
        ${this.renderWorkspaceDetails(label, items, workspace)}
        ${renderCopyIdAction("workspace", workspace.id, this.detailCopy)}
      </div>`;
  }

  private renderWorkspaceActions(workspace: Workspace, index: number): TemplateResult | null {
    const canViewOutput = this.workspaceRemovalStatuses.has(workspace.id) && this.onViewRemovalOutput !== undefined;
    const canDelete = this.onDelete !== undefined && canDeleteWorkspace(workspace);
    if (this.onMove === undefined && !canDelete && !canViewOutput) return null;
    const deleting = this.isDeleting(workspace);
    const actionLabel = workspaceRemovalActionLabel(workspace) ?? messages.t("removeWorkspace");
    return html`
      <div class="workspace-menu-actions ui-menu-group" data-menu-group="actions">
        ${this.onMove === undefined ? null : html`
          <button class="ui-button ui-menu-item" data-move ?disabled=${index === 0} @click=${() => { this.onMove?.(workspace, -1); }}>${messages.t("moveUp")}</button>
          <button class="ui-button ui-menu-item" data-move ?disabled=${index === this.workspaces.length - 1} @click=${() => { this.onMove?.(workspace, 1); }}>${messages.t("moveDown")}</button>
        `}
        ${canViewOutput ? html`
          <button type="button" class="ui-button ui-menu-item" @click=${() => {
            this.openMenuWorkspaceId = undefined;
            this.onViewRemovalOutput?.(workspace);
          }}>${messages.t("viewRemovalOutput")}</button>
        ` : null}
        ${canDelete ? html`
          <button class="danger ui-button ui-menu-item" title=${deleting ? messages.t("removalProgress") : actionLabel} ?disabled=${deleting} @click=${() => { this.delete(workspace); }}>${deleting ? messages.t("removing") : actionLabel}</button>
        ` : null}
      </div>
    `;
  }

  private renderTrustToggle(workspace: Workspace): TemplateResult {
    return html`
      <div class="workspace-menu-trust ui-menu-group" data-menu-group="options">
        ${renderTrustMenuControl({
          id: `${workspaceMenuId(workspace.id)}-trusted`,
          state: this.trustByWorkspaceId[workspace.id],
          label: messages.t("trusted"),
          busyLabel: messages.t("trustedBusy"),
          onChange: (trusted) => { void this.setTrust(workspace, trusted); },
        })}
      </div>
    `;
  }

  /** Fields worth carrying across a loading/saving transition, minus any prior error. */
  private trustBase(state: TrustMenuState | undefined): TrustMenuState {
    return {
      ...(state?.trusted === undefined ? {} : { trusted: state.trusted }),
    };
  }

  private setTrustState(workspaceId: string, state: TrustMenuState): void {
    this.trustByWorkspaceId = { ...this.trustByWorkspaceId, [workspaceId]: state };
  }

  private async loadTrust(workspace: Workspace): Promise<void> {
    const existing = this.trustByWorkspaceId[workspace.id];
    if (existing?.loading === true || existing?.saving === true) return;
    this.setTrustState(workspace.id, { ...this.trustBase(existing), loading: true });
    try {
      const result = await trustApi.workspaceTrust(workspace.projectId, workspace.id, this.machineId);
      this.setTrustState(workspace.id, { trusted: result.trusted });
    } catch (error) {
      this.setTrustState(workspace.id, { error: error instanceof Error ? error.message : String(error) });
    }
  }

  private async setTrust(workspace: Workspace, trusted: boolean): Promise<void> {
    const existing = this.trustByWorkspaceId[workspace.id];
    this.setTrustState(workspace.id, { trusted, saving: true });
    try {
      const result = await trustApi.setWorkspaceTrust(workspace.projectId, workspace.id, trusted, this.machineId);
      this.setTrustState(workspace.id, { trusted: result.trusted });
    } catch (error) {
      // Keep the prior checkbox value (revert the optimistic flip) and surface why.
      this.setTrustState(workspace.id, { ...this.trustBase(existing), error: error instanceof Error ? error.message : String(error) });
    }
  }

  private renderWorkspaceDetails(label: string, items: WorkspaceLabelItem[], workspace: Workspace): TemplateResult {
    return html`
      <dl class="workspace-menu-details ui-menu-details">
        <div class="workspace-detail-row ui-menu-detail">
          <dt>${messages.t("workspace")}</dt>
          <dd>${label}${this.detailCopy.render({ key: `${workspace.id}:label`, text: () => workspace.label }, messages.t("copyLabel"))}</dd>
        </div>
        <div class="workspace-detail-row ui-menu-detail">
          <dt>${messages.t("path")}</dt>
          <dd title=${workspace.path}><bdi dir="ltr">${workspace.path}</bdi>${this.detailCopy.render(workspacePathCopyTarget(workspace), messages.t("copyPath"))}</dd>
        </div>
        ${items.length === 0 ? null : html`
          <div class="workspace-detail-row ui-menu-detail">
            <dt>${messages.t("details")}</dt>
            <dd><span class="workspace-label">${renderWorkspaceLabelInlineItems(items)}</span></dd>
          </div>
        `}
      </dl>
    `;
  }

  private delete(workspace: Workspace): void {
    if (this.isDeleting(workspace)) return;
    this.openMenuWorkspaceId = undefined;
    this.onDelete?.(workspace);
  }

  private isDeleting(workspace: Workspace): boolean {
    return this.workspaceRemovalStatuses.get(workspace.id) === "removing";
  }

  private toggleMenu(workspaceId: string): void {
    if (this.openMenuWorkspaceId === workspaceId) {
      this.openMenuWorkspaceId = undefined;
      return;
    }
    this.openMenuWorkspaceId = workspaceId;
    const workspace = this.workspaces.find((candidate) => candidate.id === workspaceId);
    if (workspace !== undefined) void this.loadTrust(workspace);
  }

  private handleWorkspaceKeydown(event: KeyboardEvent, workspace: Workspace): void {
    this.reorder.consumeClick();
    if (event.key === "Escape" && this.openMenuWorkspaceId === workspace.id) {
      event.preventDefault();
      event.stopPropagation();
      this.openMenuWorkspaceId = undefined;
      return;
    }
    handleSelectableRowKeyboard(event, {
      activate: () => this.onSelect?.(workspace),
      previousSection: this.onFocusPreviousSection === undefined ? undefined : () => { void this.onFocusPreviousSection?.(); },
      nextSection: this.onFocusNextSection === undefined ? undefined : () => { void this.onFocusNextSection?.(); },
      cancel: this.onCancelKeyboardNavigation === undefined ? undefined : () => { void this.onCancelKeyboardNavigation?.(); },
    });
  }

  private scrollSelectedIntoView(): void {
    this.renderRoot.querySelector<HTMLElement>(".action-row.selected")?.scrollIntoView({ block: "nearest" });
  }

  static override styles = [listStyles, sidebarListStyles];
}

function workspacePrimaryLabel(workspace: Workspace): string {
  return workspace.isMain ? messages.t("mainLabel", { label: workspace.label }) : workspace.label;
}

function workspaceMenuId(workspaceId: string): string {
  return `workspace-menu-${encodeURIComponent(workspaceId)}`;
}

import { html, nothing } from "lit";
import type { Project, SessionActivity, SessionInfo, SessionStatus, Workspace } from "../api";
import type { StatusFlags } from "../../../shared/machineStatus";
import { copyDetailLabels, sessionLinkCopyTarget, workspacePathCopyTarget } from "../navigationCopy";
import type { WorkspaceLabelItem } from "../plugins/types";
import { projectWorkspaceMessages as messages } from "../projectWorkspaceMessages";
import { isCreatingSessionId } from "../route";
import { sessionLabel } from "../sessionLabels";
import { sessionNavigationMessages as sessionMessages } from "./sessionNavigationText";
import { isArchivableSessionInfo, isTransientNewSessionInfo } from "../sessionPersistence";
import { sessionRowIsWorking } from "../sessionRowActivity";
import { canDeleteWorkspace, workspaceRemovalActionLabel, type WorkspaceRemovalStatuses } from "../workspaceDeletion";
import { renderCopyIdAction } from "./copyIdAction";
import type { DetailCopyController } from "./detailCopy";
import { projectRootTrustTarget, workspaceTrustTarget, type NavigationMenuTrust } from "./navigationMenuTrust";
import { renderTrustMenuControl } from "./trustMenuControl";
import { renderWorkspaceLabelInlineItems } from "./workspaceLabel";

type Action = (() => void) | undefined;
interface MoveActions {
  index: number;
  count: number;
  run: (direction: -1 | 1) => void;
}

function renderMove(move?: MoveActions, pin = false) {
  if (move === undefined) return nothing;
  const text = pin ? sessionMessages : messages;
  return html`
    <button class="ui-button ui-menu-item" ?data-pin-move=${pin} ?data-move=${!pin} ?disabled=${move.index === 0} @click=${() => { move.run(-1); }}>${text.t("moveUp")}</button>
    <button class="ui-button ui-menu-item" ?data-pin-move=${pin} ?data-move=${!pin} ?disabled=${move.index === move.count - 1} @click=${() => { move.run(1); }}>${text.t("moveDown")}</button>`;
}

export interface ProjectMenu {
  project: Project;
  machineId: string;
  move?: MoveActions | undefined;
  settings?: Action;
  close: () => void;
}

export function renderProjectMenu(menu: ProjectMenu, trust: NavigationMenuTrust, copy: DetailCopyController) {
  const { project, machineId } = menu;
  const target = projectRootTrustTarget(project, machineId);
  const id = `project-menu-${encodeURIComponent(project.id)}`;
  return html`
    <div class="ui-menu-group" data-menu-group="actions">
      ${renderMove(menu.move)}
      ${menu.settings === undefined ? null : html`<button class="ui-button ui-menu-item" data-project-settings @click=${menu.settings}>${messages.t("projectSettingsAction")}</button>`}
      <button class="ui-button ui-menu-item" title=${messages.t("closeProject")} @click=${menu.close}>${messages.t("closeProject")}</button>
    </div>
    <div class="project-menu-trust ui-menu-group" data-menu-group="options">
      ${renderTrustMenuControl({
        id: `${id}-trusted`, state: trust.state(target), label: messages.t("trustRoot"), busyLabel: messages.t("trustRootBusy"),
        describedBy: `${id}-path`, onChange: (trusted) => { void trust.set(target, trusted); },
      })}
    </div>
    <div class="ui-menu-group" data-menu-group="details">
      <dl class="workspace-menu-details ui-menu-details">
        <div class="workspace-detail-row ui-menu-detail">
          <dt>${messages.t("path")}</dt>
          <dd title=${project.path}><bdi dir="ltr" id=${`${id}-path`}>${project.path}</bdi>${copy.render({ key: target.key, text: () => project.path }, messages.t("copyPath"))}</dd>
        </div>
      </dl>
      ${renderCopyIdAction("project", project.id, copy)}
    </div>`;
}

export interface WorkspaceMenu {
  workspace: Workspace;
  machineId: string;
  label: string;
  labels: WorkspaceLabelItem[];
  removals: WorkspaceRemovalStatuses;
  move?: MoveActions | undefined;
  remove?: Action;
  viewRemovalOutput?: Action;
}

export function workspacePrimaryLabel(workspace: Workspace): string {
  return workspace.isMain ? messages.t("mainLabel", { label: workspace.label }) : workspace.label;
}

export function renderWorkspaceMenu(menu: WorkspaceMenu, trust: NavigationMenuTrust, copy: DetailCopyController) {
  const { workspace, machineId, label, labels, removals } = menu;
  const target = workspaceTrustTarget(workspace, machineId);
  const canViewOutput = removals.has(workspace.id) && menu.viewRemovalOutput !== undefined;
  const canDelete = menu.remove !== undefined && canDeleteWorkspace(workspace);
  const deleting = removals.get(workspace.id) === "removing";
  const actionLabel = workspaceRemovalActionLabel(workspace) ?? messages.t("removeWorkspace");
  return html`
    ${menu.move === undefined && !canViewOutput && !canDelete ? null : html`
      <div class="workspace-menu-actions ui-menu-group" data-menu-group="actions">
        ${renderMove(menu.move)}
        ${canViewOutput ? html`<button type="button" class="ui-button ui-menu-item" @click=${menu.viewRemovalOutput}>${messages.t("viewRemovalOutput")}</button>` : null}
        ${canDelete ? html`<button class="danger ui-button ui-menu-item" title=${deleting ? messages.t("removalProgress") : actionLabel}
          ?disabled=${deleting} @click=${menu.remove}>${deleting ? messages.t("removing") : actionLabel}</button>` : null}
      </div>`}
    <div class="workspace-menu-trust ui-menu-group" data-menu-group="options">
      ${renderTrustMenuControl({
        id: `workspace-menu-${encodeURIComponent(workspace.id)}-trusted`, state: trust.state(target),
        label: messages.t("trusted"), busyLabel: messages.t("trustedBusy"), onChange: (trusted) => { void trust.set(target, trusted); },
      })}
    </div>
    <div class="ui-menu-group" data-menu-group="details">
      <dl class="workspace-menu-details ui-menu-details">
        <div class="workspace-detail-row ui-menu-detail">
          <dt>${messages.t("workspace")}</dt>
          <dd>${label}${copy.render({ key: `${workspace.id}:label`, text: () => workspace.label }, messages.t("copyLabel"))}</dd>
        </div>
        <div class="workspace-detail-row ui-menu-detail">
          <dt>${messages.t("path")}</dt>
          <dd title=${workspace.path}><bdi dir="ltr">${workspace.path}</bdi>${copy.render(workspacePathCopyTarget(workspace), messages.t("copyPath"))}</dd>
        </div>
        ${labels.length === 0 ? null : html`
          <div class="workspace-detail-row ui-menu-detail">
            <dt>${messages.t("details")}</dt><dd><span class="workspace-label">${renderWorkspaceLabelInlineItems(labels)}</span></dd>
          </div>`}
      </dl>
      ${renderCopyIdAction("workspace", workspace.id, copy)}
    </div>`;
}

export interface SessionMenu {
  session: SessionInfo;
  machineId: string;
  status?: SessionStatus | undefined;
  activity?: SessionActivity | undefined;
  flags?: Readonly<Record<string, StatusFlags>> | undefined;
  unread: boolean;
  descendantCount: number;
  pin?: Action;
  unpin?: Action;
  movePin?: MoveActions | undefined;
  restore?: Action;
  deleteArchived?: Action;
  discard?: Action;
  rename?: Action;
  markRead?: Action;
  markUnread?: Action;
  archive?: Action;
  archiveTree?: Action;
  detach?: Action;
  reload?: Action;
}

export function renderSessionMenu(menu: SessionMenu, copy: DetailCopyController) {
  const { session, status, activity, flags, machineId, descendantCount } = menu;
  const canArchive = isArchivableSessionInfo(session, status);
  const working = sessionRowIsWorking(session, status, activity, flags);
  const linkCopy = sessionLinkCopyTarget(session, machineId, status);
  return html`
    <div class="ui-menu-group" data-menu-group="actions">
      ${menu.pin === undefined ? null : html`<button class="ui-button ui-menu-item" @click=${menu.pin}>${sessionMessages.t("pin")}</button>`}
      ${menu.unpin === undefined ? null : html`<button class="ui-button ui-menu-item" @click=${menu.unpin}>${sessionMessages.t("unpin")}</button>`}
      ${renderMove(menu.movePin, true)}
      ${session.archived === true ? html`
        <button class="ui-button ui-menu-item" title=${sessionMessages.t("restoreTitle")} @click=${menu.restore}>${sessionMessages.t("restore")}</button>
        <button class="danger ui-button ui-menu-item" title=${sessionMessages.t("deleteArchivedTitle")} @click=${menu.deleteArchived}>${sessionMessages.t("deleteArchived")}</button>
      ` : isTransientNewSessionInfo(session, status) ? html`
        <button class="ui-button ui-menu-item" title=${sessionMessages.t("deleteTransient")} @click=${menu.discard}>${sessionMessages.t("delete")}</button>
      ` : html`
        ${menu.rename === undefined ? null : html`<button class="ui-button ui-menu-item" @click=${menu.rename}>${sessionMessages.t("rename")}</button>`}
        ${menu.unread ? html`<button class="ui-button ui-menu-item" title=${sessionMessages.t("markReadTitle")} @click=${menu.markRead}>${sessionMessages.t("markAsRead")}</button>` : session.agentSubsession !== true ? html`<button class="ui-button ui-menu-item" title=${sessionMessages.t("markUnreadTitle")} @click=${menu.markUnread}>${sessionMessages.t("markAsUnread")}</button>` : null}
        ${canArchive ? html`
          <button class="ui-button ui-menu-item" title=${sessionMessages.t("archiveTitle")} @click=${menu.archive}>${sessionMessages.t("archive")}</button>
          ${descendantCount > 0 ? html`<button class="ui-button ui-menu-item" title=${sessionMessages.t("archiveDescendantsTitle")} @click=${menu.archiveTree}>${sessionMessages.t("archiveDescendants", { count: descendantCount })}</button>` : null}
        ` : null}
        ${session.parentSessionPath !== undefined ? html`<button class="ui-button ui-menu-item" title=${sessionMessages.t("detach")} @click=${menu.detach}>${sessionMessages.t("detach")}</button>` : null}
        ${canArchive ? html`<button class="ui-button ui-menu-item" title=${working ? sessionMessages.t("stopBeforeReload") : sessionMessages.t("reloadTitle")} ?disabled=${working} @click=${menu.reload}>${sessionMessages.t("reload")}</button>` : null}
      `}
    </div>
    ${isCreatingSessionId(session.id) ? null : html`
      <div class="ui-menu-group" data-menu-group="details">
        ${linkCopy === undefined ? null : copy.render(linkCopy, copyDetailLabels.t("sessionLink"), "menu-item")}
        ${renderCopyIdAction("session", session.id, copy)}
      </div>`}`;
}

export function confirmDeleteArchivedSession(session: SessionInfo, remove: () => void): void {
  if (confirm(sessionMessages.t("confirmDelete", { label: sessionLabel(session) }))) remove();
}

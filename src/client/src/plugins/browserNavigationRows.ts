import type { PluginBrowserNavigationRows, PluginNavigationRowAttention } from "../../../plugin-api";
import { CORE_STATUS_FLAGS, type StatusFlags } from "../../../shared/machineStatus";
import type { AppState } from "../appState";
import { hasStatusUnread, statusActivityKind, statusWorkKind } from "../components/activityBadge";
import { shouldShowWorkspaceSelection } from "../controllers/workspaceSelection";
import { workspaceRemovalStatuses } from "../workspaceDeletion";

function attention(flags: StatusFlags | undefined): PluginNavigationRowAttention {
  return Object.freeze({
    busy: flags?.[CORE_STATUS_FLAGS.working] === true,
    unread: hasStatusUnread(flags),
    needsInput: statusActivityKind(flags) === "intervention-required",
    work: statusWorkKind(flags) ?? "idle",
  });
}

/** Project existing browser state without leaking the underlying mutable records to contributions. */
export function browserNavigationRows(state: AppState, machineId: string): PluginBrowserNavigationRows {
  const status = state.machineStatusSnapshots[machineId];
  const projects = Object.freeze(state.projects.map(({ id, name, path }) =>
    Object.freeze({ id, name, path, attention: attention(status?.projects[id]) })));
  const projectId = state.selectedProject?.id;
  if (projectId === undefined) return Object.freeze({ projects, loadingProjects: state.isLoadingProjects });
  const removal = workspaceRemovalStatuses(state.workspaceDeletionRuns);
  const workspaces = Object.freeze(state.workspaces.filter((workspace) => workspace.projectId === projectId).map(({ id, label, path, isMain }) => {
    const removalStatus = removal.get(id);
    return Object.freeze({ id, projectId, label, path, isMain, attention: attention(status?.workspaces[id]), ...(removalStatus === undefined ? {} : { removalStatus }) });
  }));
  return Object.freeze({ projects, loadingProjects: state.isLoadingProjects, project: Object.freeze({
    id: projectId, loadingWorkspaces: state.isLoadingWorkspaces,
    workspaceSelectionVisible: shouldShowWorkspaceSelection(state.workspaceResolution), workspaces,
  }) });
}

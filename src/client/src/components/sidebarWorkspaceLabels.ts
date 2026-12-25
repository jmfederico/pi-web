import type { PluginCatalogReadOptions, SidebarPanelContext } from "../../../plugin-api";
import type { Workspace } from "../api";
import type { WorkspaceLabelItem } from "../plugins/types";
import { renderWorkspaceLabelInlineItems } from "./workspaceLabel";

interface SidebarWorkspaceLabelDependencies {
  machineId: string;
  isCurrent: () => boolean;
  currentWorkspaces: () => readonly Workspace[];
  loadWorkspaces: (projectId: string, machineId: string, options?: PluginCatalogReadOptions) => Promise<readonly Workspace[]>;
  labelItems: (workspace: Workspace) => WorkspaceLabelItem[];
}

export function createSidebarWorkspaceLabelResolver({
  machineId, isCurrent, currentWorkspaces, loadWorkspaces, labelItems,
}: SidebarWorkspaceLabelDependencies): NonNullable<SidebarPanelContext["resolveWorkspaceLabels"]> {
  const empty = () => [];
  return async ({ projectId, workspaceId }, options) => {
    if (!isCurrent()) return empty;
    const signal = options?.signal;
    signal?.throwIfAborted();
    const matches = (workspace: Workspace) => workspace.projectId === projectId && workspace.id === workspaceId;
    const currentWorkspace = () => currentWorkspaces().find(matches);
    const resolved = currentWorkspace() ?? (await loadWorkspaces(projectId, machineId, options)).find(matches);
    signal?.throwIfAborted();
    if (!isCurrent()) return empty;
    if (resolved === undefined) throw new Error("Workspace for workspace labels is unavailable");
    return () => {
      if (!isCurrent() || signal?.aborted === true) return [];
      return renderWorkspaceLabelInlineItems(labelItems(currentWorkspace() ?? resolved));
    };
  };
}

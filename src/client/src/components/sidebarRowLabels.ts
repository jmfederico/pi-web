import type { TemplateResult } from "lit";
import type { PluginCatalogReadOptions, PluginNavigationRowLabels, PluginSessionSnapshot, PluginWorkspaceSelection } from "../../../plugin-api";
import type { Workspace } from "../api";
import { helperError } from "../plugins/helperError";

interface SidebarRowLabelDependencies {
  machineId: string;
  signal: AbortSignal;
  currentWorkspaces: () => readonly Workspace[];
  loadWorkspaces: (projectId: string, machineId: string, options?: PluginCatalogReadOptions) => Promise<readonly Workspace[]>;
  workspaceLabels: (workspace: Workspace) => readonly TemplateResult[];
  sessionLabels: (session: PluginSessionSnapshot, workspace: Workspace) => readonly TemplateResult[];
}

export function createSidebarRowLabelResolver({
  machineId, signal, currentWorkspaces, loadWorkspaces, workspaceLabels, sessionLabels,
}: SidebarRowLabelDependencies): (target: PluginWorkspaceSelection) => Promise<PluginNavigationRowLabels> {
  return async ({ projectId, workspaceId }) => {
    signal.throwIfAborted();
    const matches = (workspace: Workspace) => workspace.projectId === projectId && workspace.id === workspaceId;
    const currentWorkspace = () => currentWorkspaces().find(matches);
    const resolved = currentWorkspace() ?? (await loadWorkspaces(projectId, machineId, { signal })).find(matches);
    signal.throwIfAborted();
    if (resolved === undefined) throw helperError("unavailable", "The requested workspace is unavailable");
    const latest = () => currentWorkspace() ?? resolved;
    // Renderers run during render, so an ended operation gets no labels rather than an exception.
    return Object.freeze({
      workspace: () => signal.aborted ? [] : workspaceLabels(latest()),
      session: (session: PluginSessionSnapshot) => {
        const workspace = latest();
        return signal.aborted || workspace.path !== session.cwd ? [] : sessionLabels(session, workspace);
      },
    });
  };
}

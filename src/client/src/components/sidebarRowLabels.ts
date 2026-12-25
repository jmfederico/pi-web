import type { TemplateResult } from "lit";
import type { PluginCatalogReadOptions, PluginSessionSnapshot, SidebarPanelContextV6 } from "../../../plugin-api";
import type { Workspace } from "../api";
import { helperError } from "../plugins/helperError";

interface SidebarRowLabelDependencies {
  machineId: string;
  /** Ends when the panel is replaced or its machine changes. */
  mount: AbortSignal;
  currentWorkspaces: () => readonly Workspace[];
  loadWorkspaces: (projectId: string, machineId: string, options?: PluginCatalogReadOptions) => Promise<readonly Workspace[]>;
  workspaceLabels: (workspace: Workspace) => readonly TemplateResult[];
  sessionLabels: (session: PluginSessionSnapshot, workspace: Workspace) => readonly TemplateResult[];
}

export function createSidebarRowLabelResolver({
  machineId, mount, currentWorkspaces, loadWorkspaces, workspaceLabels, sessionLabels,
}: SidebarRowLabelDependencies): NonNullable<SidebarPanelContextV6["resolveRowLabels"]> {
  return async ({ projectId, workspaceId }, options) => {
    const signal = options?.signal === undefined ? mount : AbortSignal.any([mount, options.signal]);
    signal.throwIfAborted();
    const matches = (workspace: Workspace) => workspace.projectId === projectId && workspace.id === workspaceId;
    const currentWorkspace = () => currentWorkspaces().find(matches);
    const resolved = currentWorkspace() ?? (await loadWorkspaces(projectId, machineId, { signal })).find(matches);
    signal.throwIfAborted();
    if (resolved === undefined) throw helperError("unavailable", "The requested workspace is unavailable");
    const latest = () => currentWorkspace() ?? resolved;
    // Renderers run during render, so an ended panel gets no labels rather than an exception.
    return Object.freeze({
      workspace: () => signal.aborted ? [] : workspaceLabels(latest()),
      session: (session: PluginSessionSnapshot) => {
        const workspace = latest();
        return signal.aborted || workspace.path !== session.cwd ? [] : sessionLabels(session, workspace);
      },
    });
  };
}

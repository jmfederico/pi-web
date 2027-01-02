import type { PluginNavigationRowTarget } from "../../../../plugin-api";
import { sessionsApi, workspacesApi, type SessionInfo, type Workspace } from "../../api";

export type SidebarRowActionData =
  | { kind: "project" }
  | { kind: "workspace"; workspaces: Workspace[] }
  | { kind: "session"; sessions: SessionInfo[] };

export async function loadSidebarRowActionData(
  target: PluginNavigationRowTarget,
  machineId: string,
  signal: AbortSignal,
  selectedWorkspace: Workspace | undefined,
  selectedSessions: readonly SessionInfo[],
): Promise<SidebarRowActionData | undefined> {
  if (target.kind === "project") return { kind: "project" };
  if (target.kind === "session" && selectedWorkspace?.projectId === target.projectId && selectedWorkspace.id === target.workspaceId
    && selectedSessions.some(({ id, cwd }) => id === target.sessionId && cwd === selectedWorkspace.path)) {
    return { kind: "session", sessions: selectedSessions.filter(({ cwd }) => cwd === selectedWorkspace.path) };
  }
  const workspaces = await workspacesApi.workspaces(target.projectId, machineId, { signal });
  const workspace = workspaces.find(({ id }) => id === target.workspaceId);
  if (workspace === undefined) return undefined;
  if (target.kind === "workspace") return { kind: "workspace", workspaces };
  const sessions = await sessionsApi.sessions(workspace.path, machineId, { signal, archived: false, includeSessionId: target.sessionId });
  return sessions.some(({ id, cwd }) => id === target.sessionId && cwd === workspace.path)
    ? { kind: "session", sessions: sessions.filter(({ cwd }) => cwd === workspace.path) }
    : undefined;
}

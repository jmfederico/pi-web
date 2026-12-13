import type { AppAction } from "./actions";
import type { SessionInfo, SessionStatus, Workspace } from "./api";
import type { AppState } from "./appState";
import { selectedMachineId } from "./controllers/types";
import { localization } from "./localization/browser";
import definitions from "./navigationCopy.messages";
import { coreActionMessages } from "./plugins/core/messages";
import { isCreatingSessionId, sessionLinkUrl } from "./route";
import { isArchivableSessionInfo } from "./sessionPersistence";

export const copyDetailLabels = localization.registerMessages("core.copyId", definitions);

type EntityKind = "session" | "workspace" | "project" | "machine";
export interface DetailCopyTarget {
  key: string;
  text: () => string;
}

export function idCopyTarget(kind: EntityKind, id: string): DetailCopyTarget {
  return { key: JSON.stringify([kind, id]), text: () => id };
}

export function workspacePathCopyTarget(workspace: Workspace): DetailCopyTarget {
  return { key: `${workspace.id}:path`, text: () => workspace.path };
}

export function sessionLinkCopyTarget(session: SessionInfo, machineId: string, status?: SessionStatus): DetailCopyTarget | undefined {
  if (isCreatingSessionId(session.id) || (session.archived !== true && !isArchivableSessionInfo(session, status))) return undefined;
  return { key: JSON.stringify(["session-link", machineId, session.id]), text: () => sessionLinkUrl(machineId, session.id) };
}

export function navigationCopyActions(state: AppState, copy: (target: DetailCopyTarget) => Promise<void>): AppAction[] {
  const session = state.selectedSession;
  const workspace = state.selectedWorkspace;
  const action = (id: string, label: "session" | "workspace" | "workspacePath" | "sessionLink", group: "groupSession" | "groupWorkspace", target: DetailCopyTarget | undefined): AppAction => ({
    id,
    get title() { return copyDetailLabels.t(label); },
    get group() { return coreActionMessages.t(group); },
    enabled: target !== undefined,
    run: () => target === undefined ? undefined : copy(target),
  });
  return [
    action("core:session.copy-id", "session", "groupSession", session === undefined || isCreatingSessionId(session.id) ? undefined : idCopyTarget("session", session.id)),
    action("core:session.copy-link", "sessionLink", "groupSession", session === undefined ? undefined : sessionLinkCopyTarget(session, selectedMachineId(state), state.status)),
    action("core:workspace.copy-id", "workspace", "groupWorkspace", workspace === undefined ? undefined : idCopyTarget("workspace", workspace.id)),
    action("core:workspace.copy-path", "workspacePath", "groupWorkspace", workspace === undefined ? undefined : workspacePathCopyTarget(workspace)),
  ];
}

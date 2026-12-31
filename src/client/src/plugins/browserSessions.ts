import type { PluginBrowserSessionList, PluginBrowserSessions, PluginSessionAttention } from "../../../plugin-api";
import type { SessionInfo } from "../api";
import type { AppState } from "../appState";
import { isCachedNewSessionInfo } from "../cachedNewSessions";
import { sessionLabel } from "../sessionLabels";
import { normalizeSessionPath } from "../sessionPaths";
import { sessionPersistenceState } from "../sessionPersistence";
import { sessionRowActivityKind, sessionRowIsWorking, sessionRowUnread } from "../sessionRowActivity";
import { PluginSelectionHost } from "./selection";

export function publicSessionActivity(kind: ReturnType<typeof sessionRowActivityKind>): PluginSessionAttention["activity"] {
  return kind === "intervention-required" ? "needs-input" : kind === "sending" ? "sending" : kind === undefined ? "idle" : "working";
}

/** Project only browser-visible summary data; session-file paths stay private. */
export function browserSessionList(state: AppState, machineId: string, unread: ReadonlySet<string>, sessions: readonly SessionInfo[] = state.sessions, loading = false): PluginBrowserSessionList | undefined {
  const workspace = state.selectedWorkspace;
  if (workspace === undefined) return undefined;
  const idsByPath = new Map(sessions.filter(({ path }) => path !== "").map(({ path, id }) => [normalizeSessionPath(path), id]));
  const flags = state.machineStatusSnapshots[machineId]?.sessions;
  return {
    workspace: { projectId: workspace.projectId, workspaceId: workspace.id },
    startingCount: state.startingSessionCount,
    ...(loading ? { loading: true } : {}),
    sessions: sessions.map((session) => {
      const status = state.sessionStatuses[session.id];
      const parent = session.parentSessionPath === undefined ? undefined : idsByPath.get(normalizeSessionPath(session.parentSessionPath));
      const sessionActivity = state.sessionActivities[session.id];
      const sending = state.sendingPrompts[session.id] === true;
      const activity = sessionRowActivityKind(session, status, sessionActivity, sending, flags);
      const busy = session.archived !== true && !isCachedNewSessionInfo(session)
        && (sending || sessionRowIsWorking(session, status, sessionActivity, flags));
      const persistence = sessionPersistenceState(session, status);
      const creation = sessionActivity?.phase;
      return {
        id: session.id, label: sessionLabel(session),
        persistence, messageCount: session.messageCount, archived: session.archived === true,
        ...(persistence === "transient" && (creation === "active" || creation === "error") ? { creation } : {}),
        created: session.created, modified: session.modified,
        ...(session.archivedAt === undefined ? {} : { archivedAt: session.archivedAt }),
        ...(session.metadata === undefined ? {} : { metadata: structuredClone(session.metadata) }),
        ...(parent === undefined || parent === session.id ? {} : { parentSessionId: parent }),
        hasParent: session.parentSessionPath !== undefined, agentSubsession: session.agentSubsession === true,
        busy,
        attention: { activity: publicSessionActivity(activity), unread: sessionRowUnread(session, unread) },
      };
    }),
  };
}

export class PluginBrowserSessionsHost {
  private readonly changes: PluginSelectionHost<{ machineId: string; list: PluginBrowserSessionList | undefined }>;

  constructor(read: () => { state: AppState; machineId: string; unread: ReadonlySet<string>; loading: boolean; labelRevision: number }) {
    this.changes = new PluginSelectionHost(() => {
      const { state, machineId, unread, loading } = read();
      return { machineId, list: browserSessionList(state, machineId, unread, state.sessions, loading) };
    }, "browser sessions", () => {
      const { state, machineId, unread, loading, labelRevision } = read();
      // A pending session's display name is a live localized getter.
      return [machineId, state.selectedWorkspace, state.sessions, state.startingSessionCount, loading, unread, labelRevision,
        state.sessionStatuses, state.sessionActivities, state.sendingPrompts, state.machineStatusSnapshots[machineId]?.sessions];
    });
  }

  notifyChanged(): void { this.changes.notifyChanged(); }

  forPlugin(machineId: string, pluginId: string, signal: AbortSignal): Omit<PluginBrowserSessions, "run"> {
    const source = this.changes.forPlugin(pluginId, signal);
    const getSnapshot = () => {
      signal.throwIfAborted();
      const value = source.getSnapshot();
      return value.machineId === machineId ? value.list : undefined;
    };
    return Object.freeze<Omit<PluginBrowserSessions, "run">>({
      getSnapshot,
      subscribe(listener, options) {
        signal.throwIfAborted();
        let visible = getSnapshot() !== undefined;
        return source.subscribe((value) => {
          const list = value.machineId === machineId ? value.list : undefined;
          if (list === undefined && !visible) return;
          visible = list !== undefined;
          return listener(list);
        }, options);
      },
    });
  }
}

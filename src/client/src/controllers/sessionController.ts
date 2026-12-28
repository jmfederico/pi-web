import { api as defaultApi, type AskUserSubmission, type CommandResult, type ExtensionDialogAnswer, type ExtensionDialogCloseReason, type ExtensionDialogCloseResponse, type ExtensionDialogOutcome, type MessagePage, type PendingExtensionDialog, type PromptAttachment, type QueuedSessionMessage, type SessionActivity, type SessionBulkFailure, type SessionCleanupExecuteResponse, type SessionInfo, type SessionModelCatalogResponse, type SessionModelScopeMode, type SessionRef, type SessionStatus, type SessionStreamSnapshot, type SessionTreeForkResult, type SessionTreeNavigateResult, type SessionTreeSnapshot, type SessionTreeSummaryChoice, type Workspace } from "../api";
import type { AppState, ClosedExtensionDialog } from "../appState";
import { NetworkRequestError } from "../api/http";
import { BrowserErrorReporter, sessionBrowserErrorScope, workspaceBrowserErrorScope, type SessionBrowserErrorOwner } from "../browserErrors";
import { forgetCachedNewSession, isCachedNewSessionInfo, markCachedNewSessionInfo, mergeCachedNewSessions, rememberCachedNewSession, stripCachedNewSessionMarker } from "../cachedNewSessions";
import { textMessage } from "../chatMessages";
import { CommandResultError, localizedCommandResult } from "../commandResultMessages";
import { HistoryActionError } from "../chatActionMessages";
import { machineSessionKey } from "../machineKeys";
import { samePromptChipTarget, type PromptChipTarget } from "../promptChips";
import { isCreatingSessionId } from "../route";
import { clearDraft, loadDraft, moveDraft, saveDraft } from "../promptDraftStorage";
import { clearStagedAttachments, loadStagedAttachments, moveStagedAttachments, saveStagedAttachments, type PendingAttachment } from "../promptAttachmentStaging";
import { clearAskDraft } from "../askDrafts";
import { ChatTranscriptStore } from "../chatTranscriptStore";
import { isHistoryTailSlice } from "../chatHistoryCache";
import { isShellInput } from "../inputModes";
import { fileCompletionInsertText } from "../promptCompletions";
import { SessionSocket, type GlobalSessionEvent, type SessionConnectionState, type SessionUiEvent } from "../sessionSocket";
import { isArchivableSessionInfo, isTransientNewSessionInfo } from "../sessionPersistence";
import { isSessionActive } from "../../../shared/activity";
import type { PromptAttachmentDelivery, SessionNotificationInboxEvent, SessionStartupProgressEvent } from "../../../shared/apiTypes";
import { InMemorySessionSelectionMemory, markSessionArchived, markSessionsArchived, selectPreferredSession, selectionAfterArchivingSession, selectionAfterArchivingSessions, shouldDeselectAfterArchivedCollapse, type SessionSelectionMemory } from "./sessionSelection";
import { selectedMachineId, type GetState, type NavigationDestinationOptions, type NavigationFreshness, type NavigationScope, type NavigationSelection, type SetState, type UpdateUrl } from "./types";
import { TrailingRefreshCoordinator } from "./trailingRefreshCoordinator";
import { readWithNetworkRecovery } from "./networkReadRecovery";
import { pendingSessionMessages as pendingMessages, PendingSessionError } from "./pendingSessionMessages";
import { sessionFeedbackMessages as feedbackMessages, SessionFeedbackError } from "./sessionFeedbackMessages";

const MESSAGE_PAGE_SIZE = 100;
const PENDING_SESSION_START_SCOPE = ["machine", "project", "workspace", "session"] as const;
const SESSION_RESTORE_SCOPE = ["machine", "project", "workspace", "session"] as const;

export interface SessionEventSocket {
  connect(
    session: SessionRef,
    onEvent: (event: SessionUiEvent) => void,
    onReconnect?: () => void,
    machineId?: string,
    onInitialOpen?: () => void,
    onConnectionState?: (state: SessionConnectionState) => void,
  ): void;
  setHandler(onEvent: (event: SessionUiEvent) => void): void;
  reconnect(): void;
  close(): void;
}

export interface SessionNotificationSessionBridge {
  prepareSelectedSession(session: SessionInfo, machineId: string): void;
  clearSelectedSession(): void;
  refreshSelectedSession(session: SessionRef, machineId: string): Promise<void>;
  applyInboxEvent(machineId: string, event: SessionNotificationInboxEvent): void;
}

export interface PromptEditorTextReplacement {
  machineId: string;
  sessionId: string;
  text: string;
  reloadAttachments?: boolean;
}

export interface SelectedSessionReady {
  machineId: string;
  session: SessionInfo;
}

export interface SessionControllerDependencies {
  api?: typeof defaultApi;
  captureNavigation?: () => NavigationSelection;
  beginNavigationOperation?: (scope: readonly NavigationScope[]) => NavigationFreshness;
  socket?: SessionEventSocket;
  transcripts?: ChatTranscriptStore;
  notifications?: SessionNotificationSessionBridge;
  navigateToSession?: (session: SessionInfo | undefined, options?: NavigationDestinationOptions) => Promise<boolean>;
  /** Restrict incidental replacement navigation to rows the user can currently see. */
  automaticSessionCandidates?: (sessions: SessionInfo[]) => SessionInfo[];
  replacePromptEditorText?: (replacement: PromptEditorTextReplacement) => void | Promise<void>;
  onSelectedSessionReady?: (selection: SelectedSessionReady) => void;
  /** Capture before reading; publish only an accepted authoritative runtime snapshot. */
  observeSessionSnapshot?: (machineId: string, sessionId: string) => (status: SessionStatus) => void;
  /** Selection can be restored without joining a transcript hidden by the shell. */
  isChatVisible?: () => boolean;
  /** Authorize a fresh join only when the selected row belongs to the current route. */
  canRejoinSelectedSession?: () => boolean;
  onModelScopeChanged?: (revision: number) => void;
}

interface BulkSessionMutationResult {
  succeededIds: string[];
  failures: string[];
  generatedAt?: string;
}

type ClientPendingStartSessionInfo = SessionInfo & { clientPendingStart: true; machineId: string };

type QueuedPendingSessionSendInput =
  | { type: "prompt"; text: string; streamingBehavior?: "steer" | "followUp" | undefined; attachments?: PromptAttachment[] | undefined; delivery: PromptAttachmentDelivery; folder?: string | undefined }
  | { type: "shell"; text: string }
  | { type: "command"; text: string };

type QueuedPendingSessionSend = QueuedPendingSessionSendInput & { id: string };

interface PendingSessionStart {
  tempId: string;
  originWorkspace: Workspace;
  workspaceId: string;
  cwd: string;
  machineId: string;
  expectedNavigation: NavigationSelection;
  navigation?: NavigationFreshness | undefined;
  pendingUrlPublished: boolean;
  session: ClientPendingStartSessionInfo;
  queuedSends: QueuedPendingSessionSend[];
  discarded: boolean;
  /**
   * The real session id, learned from the daemon's `session.startup` events
   * long before the create request resolves. It is what lets the startup view
   * subscribe to the constructing session and answer its `session_start`
   * dialogs — the dialogs that gate the readiness the create request waits on.
   */
  backendSessionId?: string;
}

interface SuppressedCreatedSession {
  session: SessionInfo;
  machineId: string;
}

interface SelectedSessionRefreshBuffer {
  target: SelectedSessionRefreshTarget;
  historyRevision: number;
  source: string | undefined;
  events: SessionUiEvent[];
  pendingDialogs: PendingExtensionDialog[];
}

interface SelectedSessionRefreshTarget {
  session: SessionInfo;
  machineId: string;
  selectionSeq: number;
  errorOwner: SessionBrowserErrorOwner;
  recoverNetwork?: boolean;
  navigation?: NavigationFreshness | undefined;
}

export interface SessionSelectionOptions {
  /** Publish the selected row now; the shell starts its chat after navigation paints. */
  deferChatLoading?: boolean | undefined;
  updateUrl?: boolean | undefined;
  preserveTreeDialog?: boolean | undefined;
  propagateRefreshError?: boolean | undefined;
  navigation?: NavigationFreshness | undefined;
}

export class SessionController {
  private readonly socket: SessionEventSocket;
  private readonly api: typeof defaultApi;
  private readonly transcripts: ChatTranscriptStore;
  private readonly notifications: SessionNotificationSessionBridge | undefined;
  private readonly navigateToSession: SessionControllerDependencies["navigateToSession"];
  private readonly automaticSessionCandidates: (sessions: SessionInfo[]) => SessionInfo[];
  private readonly replacePromptEditorText: SessionControllerDependencies["replacePromptEditorText"];
  private readonly onSelectedSessionReady: SessionControllerDependencies["onSelectedSessionReady"];
  private readonly observeSessionSnapshot: SessionControllerDependencies["observeSessionSnapshot"];
  private readonly isChatVisible: () => boolean;
  private readonly canRejoinSelectedSession: () => boolean;
  private selectedSessionLoadDeferred = false;
  private readonly onModelScopeChanged: SessionControllerDependencies["onModelScopeChanged"];
  private readonly captureNavigation: SessionControllerDependencies["captureNavigation"];
  private readonly beginNavigationOperation: SessionControllerDependencies["beginNavigationOperation"];
  private readonly browserErrors: BrowserErrorReporter;
  private selectionSeq = 0;
  private thinkingLevelsRequest = 0;
  // A pending join still owns its URL-derived token. Once it settles while
  // current, its loaded state/socket can outlive changes to the URL spelling.
  private selectedSessionJoinNavigation: NavigationFreshness | undefined;
  private disposed = false;
  // Ownership survives transport reconnects, but not a terminal socket close.
  private selectedSessionSubscriptionSeq: number | undefined;
  private sessionConnectionOpen = false;
  // Join-time stream watermark for the selected session. `seq` is the
  // `SessionEventHub` sequence captured together with the seeded partial by the
  // stream snapshot: buffered/live events with `seq <= seq` are already reflected
  // in the committed history + seeded partial and must be dropped, so every event
  // applies exactly once. Reset whenever the selection changes.
  private streamWatermark: { sessionId: string; seq: number; source: string | undefined } | undefined;
  // Every accepted snapshot supersedes older display frames, even when the
  // unchanged transcript fast path deliberately leaves streamWatermark alone.
  private subscription: { source?: string; displayWatermark?: number } = {};
  // A session row outlives its socket. Keep its count correction with the
  // applied status, without retaining sessions removed from the catalog.
  private readonly countWatermarks = new WeakMap<SessionStatus, number>();
  // Fingerprint of the last applied selected-session refresh, bound to that
  // selection: a poll whose page, status, and partial all match what is already
  // held skips the redundant merge, sessionStorage rewrite, and render. The
  // `selectionSeq` check retires it on any (re)selection, so a join always runs
  // the full path — it must re-seed the partial and the stream watermark onto
  // the fresh state baseline.
  private lastAppliedSelectedRefresh: { selectionSeq: number; partialJson: string } | undefined;
  private pendingTranscriptEvents: SessionUiEvent[] = [];
  private refreshEventBuffer: SelectedSessionRefreshBuffer | undefined;
  private selectedSessionRecoveryTarget: SelectedSessionRefreshTarget | undefined;
  private selectedSessionReadAbort = new AbortController();
  private initialSnapshotReady: { selectionSeq: number; complete: () => void } | undefined;
  private pendingStatusBySession = new Map<string, SessionStatus>();
  private pendingActivityBySession = new Map<string, SessionActivity>();
  private pendingFrame: number | undefined;
  private pendingQueuedSendSeq = 0;
  private readonly pendingSessionStarts = new Map<string, PendingSessionStart>();
  private readonly suppressedCreatedSessions = new Map<string, SuppressedCreatedSession>();
  private readonly selectedSessionRefreshes = new TrailingRefreshCoordinator<string>();
  private readonly workspaceSessionRefreshes = new TrailingRefreshCoordinator<string>();

  constructor(
    private readonly getState: GetState,
    private readonly setState: SetState,
    private readonly updateUrl: UpdateUrl,
    private readonly sessionSelection: SessionSelectionMemory = new InMemorySessionSelectionMemory(),
    deps: SessionControllerDependencies = {},
  ) {
    this.socket = deps.socket ?? new SessionSocket();
    this.api = deps.api ?? defaultApi;
    this.transcripts = deps.transcripts ?? new ChatTranscriptStore();
    this.notifications = deps.notifications;
    this.navigateToSession = deps.navigateToSession;
    this.automaticSessionCandidates = deps.automaticSessionCandidates ?? ((sessions) => sessions);
    this.replacePromptEditorText = deps.replacePromptEditorText;
    this.onSelectedSessionReady = deps.onSelectedSessionReady;
    this.observeSessionSnapshot = deps.observeSessionSnapshot;
    this.isChatVisible = deps.isChatVisible ?? (() => true);
    this.canRejoinSelectedSession = deps.canRejoinSelectedSession ?? (() => true);
    this.onModelScopeChanged = deps.onModelScopeChanged;
    this.captureNavigation = deps.captureNavigation;
    this.beginNavigationOperation = deps.beginNavigationOperation;
    this.browserErrors = new BrowserErrorReporter(getState, setState);
  }

  applyGlobalEvent(event: GlobalSessionEvent): void {
    if (event.type === "status.update") this.queueStatusUpdate(event.status);
    else if (event.type === "activity.update") this.queueActivityUpdate(event.activity);
    else if (event.type === "session.created") this.applyCreatedSession(event.session);
    else if (event.type === "session.name") this.applySessionName(event.sessionId, event.name);
    else if (event.type === "session.metadata") this.applySessionMetadata(event.sessionId, event.metadata);
    else if (event.type === "models.changed") this.onModelScopeChanged?.(event.revision);
    else if (event.type === "session.startup") this.queueStartupProgress(event);
  }

  dispose() {
    this.disposed = true;
    this.selectedSessionReadAbort.abort();
    this.selectedSessionLoadDeferred = false;
    if (this.getState().pendingTreeActions.length > 0) this.setState({ pendingTreeActions: [] });
    this.selectionSeq += 1;
    this.selectedSessionJoinNavigation = undefined;
    this.closeSessionSubscription();
    this.clearPendingUpdates();
  }

  clearActiveSession() {
    this.cancelSelectedSessionReads();
    this.selectedSessionLoadDeferred = false;
    this.selectionSeq += 1;
    this.selectedSessionJoinNavigation = undefined;
    this.closeSessionSubscription();
    this.notifications?.clearSelectedSession();
    this.streamWatermark = undefined;
    this.clearPendingUpdates();
    // Note: sendingPrompts is intentionally NOT cleared here. Deselecting a
    // session must not cancel the in-flight upload indicator of the session
    // that is still sending; the per-session entry is cleared by send()'s
    // finally block when the request settles.
    this.sessionConnectionOpen = false;
    this.setState({ selectedSession: undefined, conversationSync: undefined, conversationRefreshedAt: undefined, messages: [], extensionDisplay: [], messagePageStart: 0, messagePageEnd: 0, messagePageTotal: 0, isLoadingEarlierMessages: false, status: undefined, activity: undefined, pendingDialogs: [], closedDialogs: [], availableThinkingLevels: [], treeDialog: undefined });
  }

  deselectSession(options?: { forgetRememberedSelection?: boolean | undefined; updateUrl?: boolean | undefined }) {
    const state = this.getState();
    const cwd = state.selectedSession?.cwd ?? state.selectedWorkspace?.path;
    if (options?.forgetRememberedSelection === true && cwd !== undefined) this.sessionSelection.forgetWorkspace(this.workspaceSelectionKey(cwd));
    this.clearActiveSession();
    if (options?.updateUrl !== false) this.updateUrl();
  }

  private automaticReplacementSession(sessions: SessionInfo[]): SessionInfo | undefined {
    const candidates = this.automaticSessionCandidates(sessions);
    return candidates.find((session) => session.archived !== true) ?? candidates[0];
  }

  private async selectSessionAfterNavigation(session: SessionInfo, expected: NavigationSelection, options?: { updateUrl?: boolean | undefined }): Promise<void> {
    if (this.navigateToSession !== undefined) {
      await this.navigateToSession(session, {
        ...(options?.updateUrl === false ? { replace: true } : {}),
        expected,
      });
      return;
    }
    await this.selectSession(session, { updateUrl: options?.updateUrl });
  }

  private async clearSessionAfterNavigation(expected: NavigationSelection): Promise<void> {
    if (!this.navigationSelectionMatchesState(expected)) return;
    const cwd = this.getState().selectedSession?.cwd ?? this.getState().selectedWorkspace?.path;
    if (this.navigateToSession !== undefined) {
      if (cwd !== undefined) this.sessionSelection.forgetWorkspace(this.workspaceSelectionKey(cwd));
      await this.navigateToSession(undefined, { expected });
      return;
    }
    this.deselectSession({ forgetRememberedSelection: true });
  }

  async clearSelectionAfterArchivedCollapse(): Promise<void> {
    const state = this.getState();
    if (!shouldDeselectAfterArchivedCollapse(state.sessions, state.selectedSession)) return;
    await this.clearSessionAfterNavigation(this.navigationSelection());
  }

  async startSession(options?: { updateUrl?: boolean | undefined }) {
    await this.beginSessionStart(options)?.completion;
  }

  /**
   * Select a temporary session immediately and start its backend creation.
   * Returns the selected temporary identity so callers can target UI that
   * belongs to it; `completion` settles when the backend start is reconciled.
   */
  beginSessionStart(options?: { updateUrl?: boolean | undefined }): { machineId: string; sessionId: string; completion: Promise<void> } | undefined {
    const workspace = this.getState().selectedWorkspace;
    if (!workspace) return undefined;
    const machineId = selectedMachineId(this.getState());
    const pendingUrlPublished = options?.updateUrl !== false;
    const pending = this.createPendingSessionStart(workspace, machineId, this.navigationSelection(), pendingUrlPublished);
    this.pendingSessionStarts.set(pending.tempId, pending);
    this.insertAndSelectPendingSession(pending.session, { updateUrl: options?.updateUrl });
    // The creation route is the handoff identity, not the previously selected session.
    if (pendingUrlPublished) pending.expectedNavigation = this.navigationSelection();
    // Start the freshness window after the pending-row URL publication. The
    // publication is part of this operation's setup. The URL guard authorizes
    // published-token handoffs; freshness also protects unpublished starts.
    pending.navigation = this.beginNavigationOperation?.(PENDING_SESSION_START_SCOPE);
    return { machineId, sessionId: pending.tempId, completion: this.completePendingSessionStart(pending.tempId, workspace.path, machineId) };
  }

  private async completePendingSessionStart(tempId: string, cwd: string, machineId: string): Promise<void> {
    try {
      const session = await this.api.startSession(cwd, machineId, tempId);
      await this.resolvePendingSessionStart(tempId, session);
    } catch (error) {
      this.failPendingSessionStart(tempId, error);
    }
  }

  preferredSession(cwd: string, sessions: SessionInfo[], targetSessionId: string | undefined): SessionInfo | undefined {
    if (isCreatingSessionId(targetSessionId)) {
      const pending = this.pendingSessionStarts.get(targetSessionId);
      // Reloaded/expired creation links are inert: never join a backend with
      // this token, fall back to another session, or issue another create.
      return pending !== undefined && !pending.discarded && pending.cwd === cwd && this.isCurrentPendingStart(pending)
        ? pending.session
        : undefined;
    }
    const latestSessionId = this.sessionSelection.latestSessionId(this.workspaceSelectionKey(cwd));
    // Restore a specific requested/remembered session deliberately, but do not
    // let a missing remembered session turn into an arbitrary hidden fallback.
    if ((targetSessionId !== undefined && targetSessionId !== "")
      || (latestSessionId !== undefined && latestSessionId !== "" && sessions.some((session) => session.id === latestSessionId))) {
      return selectPreferredSession(sessions, { targetSessionId, latestSessionId });
    }
    return selectPreferredSession(this.automaticSessionCandidates(sessions));
  }

  /** Reusing a selected row must not abandon a join retired by a newer URL. */
  canReuseSelectedSession(): boolean {
    return !this.disposed && navigationIsCurrent(this.selectedSessionJoinNavigation);
  }

  get isChatLoadDeferred(): boolean {
    return this.selectedSessionLoadDeferred;
  }

  /** Join only the current selection when the shell reveals Chat. */
  async loadSelectedSession(): Promise<void> {
    if (this.disposed || !this.selectedSessionLoadDeferred || !this.isChatVisible()) return;
    const session = this.getState().selectedSession;
    if (session === undefined) return;
    const navigation = this.beginNavigationOperation?.(SESSION_RESTORE_SCOPE);
    await this.selectSession(session, { updateUrl: false, navigation });
  }

  async selectSession(session: SessionInfo, options?: SessionSelectionOptions) {
    if (this.disposed || !navigationIsCurrent(options?.navigation)) return;
    if (isClientPendingStartSessionInfo(session)) {
      this.selectClientPendingStartSession(session, options);
      return;
    }
    const machineId = selectedMachineId(this.getState());
    const errorOwner = this.captureSessionErrorOwner(session);
    this.sessionSelection.rememberSession({ ...session, cwd: this.workspaceSelectionKey(session.cwd) });
    const seq = ++this.selectionSeq;
    this.cancelSelectedSessionReads();
    this.selectedSessionJoinNavigation = options?.navigation;
    this.closeSessionSubscription();
    this.streamWatermark = undefined;
    this.clearPendingUpdates();
    this.selectedSessionLoadDeferred = options?.deferChatLoading === true || !this.isChatVisible();
    if (this.selectedSessionLoadDeferred) this.notifications?.clearSelectedSession();
    else this.notifications?.prepareSelectedSession(session, machineId);
    const transcriptKey = this.sessionCacheKey(session.id);
    // Even a cache hit parses/normalizes the whole held transcript. Keep
    // workspace navigation limited to the selected row's lightweight metadata.
    const cached = this.selectedSessionLoadDeferred
      ? { messages: [], messagePageStart: 0, messagePageEnd: 0, messagePageTotal: 0 }
      : this.transcripts.cachedView(transcriptKey);
    this.setState({
      selectedSession: session,
      conversationSync: session.archived === true ? undefined : "catching-up",
      conversationRefreshedAt: undefined,
      extensionDisplay: [],
      ...cached,
      isLoadingEarlierMessages: false,
      ...(options?.preserveTreeDialog === true ? {} : { treeDialog: undefined }),
      status: session.archived === true ? undefined : this.getState().sessionStatuses[session.id],
      activity: session.archived === true ? undefined : this.getState().sessionActivities[session.id],
      pendingDialogs: session.archived === true ? [] : (this.getState().sessionStatuses[session.id]?.pendingDialogs ?? []),
      closedDialogs: [],
      availableThinkingLevels: [],
    });
    if (this.selectedSessionLoadDeferred) {
      // Metadata selection is complete. A later reveal joins the then-current
      // selection, after this route may have published its restored session URL.
      this.selectedSessionJoinNavigation = undefined;
      if (options?.updateUrl !== false) this.updateUrl();
      return;
    }
    try {
      if (session.archived === true) {
        const recoveryError = this.browserErrors.captureRecovery(sessionBrowserErrorScope(machineId, session.id, errorOwner), "session-refresh");
        const page = await this.api.messages(session, { limit: MESSAGE_PAGE_SIZE }, machineId);
        if (seq !== this.selectionSeq || this.getState().selectedSession?.id !== session.id || !navigationIsCurrent(options?.navigation)) return;
        this.browserErrors.clearRecovered(recoveryError);
        const history = this.transcripts.mergeHistory(transcriptKey, page);
        this.setState({ ...history, isLoadingEarlierMessages: false, status: undefined, activity: undefined, pendingDialogs: [], closedDialogs: [] });
        this.onSelectedSessionReady?.({ machineId, session });
        if (options?.updateUrl !== false) this.updateUrl();
        return;
      }
      const onSocketOpen = () => {
        if (!this.isCurrentSessionSelection(session.id, machineId, seq)) return;
        // Even the first socket can reach a different daemon than the HTTP
        // snapshot. Retire its display sequence before catch-up can fail.
        this.subscription = {};
        const buffer = this.refreshEventBuffer;
        if (buffer) buffer.events = buffer.events.filter((event) => event.type !== "extension.display");
        if (this.getState().extensionDisplay.length > 0) this.setState({ extensionDisplay: [] });
        void this.refreshSelectedSession(session.id, { recoverNetwork: true });
      };
      this.socket.connect(
        session,
        (event) => {
          if (this.isCurrentSessionSelection(session.id, machineId, seq)) this.applyEvent(event);
        },
        onSocketOpen,
        machineId,
        onSocketOpen,
        (state) => {
          if (this.isCurrentSessionSelection(session.id, machineId, seq)) this.updateSubscriptionState(state);
        },
      );
      this.selectedSessionSubscriptionSeq = seq;
      const refreshTarget: SelectedSessionRefreshTarget = {
        session,
        machineId,
        selectionSeq: seq,
        errorOwner,
        ...(options?.navigation === undefined ? {} : { navigation: options.navigation }),
      };
      // Tree mutations retain their authoritative trailing-refresh contract.
      if (options?.propagateRefreshError === true) await this.requestSelectedSessionRefresh(refreshTarget);
      else if (!await this.joinSelectedSessionSnapshot(refreshTarget)) return;
      if (!this.isCurrentRefreshTarget(refreshTarget) || !navigationIsCurrent(options?.navigation)) return;
      void this.refreshAvailableThinkingLevels();
      this.onSelectedSessionReady?.({ machineId, session });
      if (options?.updateUrl !== false) this.updateUrl();
    } catch (error) {
      const navigationCurrent = navigationIsCurrent(options?.navigation);
      if (!navigationCurrent
        || seq !== this.selectionSeq
        || this.getState().selectedSession?.id !== session.id) {
        // Scoped browser errors remain owned by the request's captured session
        // and are naturally hidden after navigation to another context.
        this.reportSessionError(session, machineId, error, errorOwner);
        // Tree navigation still needs to know when a same-session reselection's
        // shared trailing refresh failed, even though this selection is stale.
        if (options?.propagateRefreshError === true && navigationCurrent && this.isSelectedSessionIdentity(session.id, machineId)) throw error;
        return;
      }
      if (isCachedNewSessionInfo(session) && isSessionNotFoundError(error)) {
        await this.recreateCachedNewSession(session, options, seq, errorOwner);
        return;
      }
      this.reportSessionError(session, machineId, error, errorOwner);
      if (options?.propagateRefreshError === true) throw error;
    } finally {
      const navigationCurrent = navigationIsCurrent(options?.navigation);
      if (seq === this.selectionSeq && navigationCurrent) this.selectedSessionJoinNavigation = undefined;
      // A newer URL selection can retire this join before its replacement has
      // reached the controller. Release our socket in that gap, but retain its
      // stale token so restoration knows this selected row needs another join.
      // Never close a socket already owned by a newer controller selection.
      if (this.selectedSessionSubscriptionSeq === seq && !navigationCurrent
        && this.isCurrentSessionSelection(session.id, machineId, seq)) {
        this.closeSessionSubscription();
        this.updateSubscriptionState("connecting");
      }
    }
  }

  async loadEarlierMessages() {
    const state = this.getState();
    const session = state.selectedSession;
    if (!session || state.isLoadingEarlierMessages || state.messagePageStart <= 0) return;
    const machineId = selectedMachineId(state);
    const errorOwner = this.captureSessionErrorOwner(session);
    const selectionSeq = this.selectionSeq;
    const key = machineSessionKey(machineId, session.id);
    const historyRevision = this.transcripts.historyRevision(key);
    const isCurrentSelection = (): boolean => selectionSeq === this.selectionSeq
      && selectedMachineId(this.getState()) === machineId && this.getState().selectedSession?.id === session.id;
    this.setState({ isLoadingEarlierMessages: true });
    try {
      const page = await this.api.messages(session, { before: state.messagePageStart, limit: MESSAGE_PAGE_SIZE }, machineId);
      if (!isCurrentSelection() || this.transcripts.historyRevision(key) !== historyRevision) return;
      const history = this.transcripts.mergeHistory(key, page);
      this.setState(history);
    } catch (error) {
      this.reportSessionError(session, machineId, error, errorOwner);
    } finally {
      if (isCurrentSelection()) this.setState({ isLoadingEarlierMessages: false });
    }
  }

  async send(text: string, streamingBehavior?: "steer" | "followUp", attachments?: PromptAttachment[], delivery: PromptAttachmentDelivery = "inline", folder?: string, promptTarget?: PromptChipTarget): Promise<boolean> {
    const state = this.getState();
    const session = state.selectedSession;
    if (!session || session.archived === true) return false;
    // Chip-bearing sends are ordinary prompts addressed to their captured
    // conversation. A local pending queue is not server acceptance.
    if (promptTarget !== undefined && (!samePromptChipTarget(promptTarget, { machineId: selectedMachineId(state), sessionId: session.id }) || isClientPendingStartSessionInfo(session))) return false;

    const trimmed = text.trim();
    const hasAttachments = attachments !== undefined && attachments.length > 0;
    const promptOnly = promptTarget !== undefined;
    if (isClientPendingStartSessionInfo(session)) {
      if (!hasAttachments && trimmed.startsWith("/")) return this.enqueuePendingSessionSend(session, { type: "command", text });
      if (!hasAttachments && isShellInput(text)) return this.enqueuePendingSessionSend(session, { type: "shell", text });
      return this.enqueuePendingSessionSend(session, { type: "prompt", text, streamingBehavior, attachments, delivery, folder });
    }
    if (!promptOnly && !hasAttachments && trimmed.startsWith("/")) {
      return this.runCommand(text);
    }
    if (!promptOnly && !hasAttachments && isShellInput(text)) {
      return this.runShell(text);
    }

    // Capture the originating session/machine/context before any await so the
    // request, its sending indicator, and any failure stay bound to the right
    // session even if the user navigates elsewhere mid-upload.
    const machineId = selectedMachineId(this.getState());
    const errorOwner = this.captureSessionErrorOwner(session);
    return this.deliverPromptToSession(session, text, streamingBehavior, attachments, delivery, folder, machineId, { markSending: hasAttachments || promptOnly }, errorOwner);
  }

  private markSendingPrompt(sessionId: string, sending: boolean): void {
    const current = this.getState().sendingPrompts;
    if (sending) {
      if (current[sessionId] !== true) this.setState({ sendingPrompts: { ...current, [sessionId]: true } });
    } else if (sessionId in current) {
      this.setState({ sendingPrompts: omitKey(current, sessionId) });
    }
  }

  async runShell(text: string): Promise<boolean> {
    const session = this.getState().selectedSession;
    if (!session || session.archived === true) return false;
    if (isClientPendingStartSessionInfo(session)) {
      return this.enqueuePendingSessionSend(session, { type: "shell", text });
    }
    const machineId = selectedMachineId(this.getState());
    const errorOwner = this.captureSessionErrorOwner(session);
    return this.deliverShellToSession(session, text, machineId, { optimisticLine: true }, errorOwner);
  }

  async runCommand(text: string): Promise<boolean> {
    const session = this.getState().selectedSession;
    if (!session || session.archived === true) return false;
    if (isClientPendingStartSessionInfo(session)) {
      return this.enqueuePendingSessionSend(session, { type: "command", text });
    }
    const machineId = selectedMachineId(this.getState());
    const errorOwner = this.captureSessionErrorOwner(session);
    return this.deliverCommandToSession(session, text, machineId, { applyResult: true, rejectUnsupported: true }, errorOwner);
  }

  private enqueuePendingSessionSend(session: ClientPendingStartSessionInfo, input: QueuedPendingSessionSendInput): boolean {
    const pending = this.pendingSessionStarts.get(session.id);
    if (pending === undefined || pending.discarded) {
      const errorOwner = pending === undefined ? this.captureSessionErrorOwner(session) : this.captureSessionErrorOwner(session, pending.originWorkspace);
      this.reportSessionError(session, session.machineId, new PendingSessionError(() => pendingMessages.t("queueUnavailable")), errorOwner);
      return false;
    }
    const queued: QueuedPendingSessionSend = { ...input, id: `pending-send-${String(++this.pendingQueuedSendSeq)}` };
    pending.queuedSends.push(queued);
    const state = this.getState();
    const current = state.clientQueuedSessionMessages[session.id] ?? [];
    const activity = creatingPendingSessionActivity(session.id, pending.queuedSends.length);
    this.setState({
      clientQueuedSessionMessages: { ...state.clientQueuedSessionMessages, [session.id]: [...current, queuedSessionMessagePreview(queued)] },
      sessionActivities: { ...state.sessionActivities, [session.id]: activity },
      activity: state.selectedSession?.id === session.id ? activity : state.activity,
      error: "",
    });
    return true;
  }

  private async flushQueuedPendingSends(session: SessionInfo, machineId: string, queuedSends: readonly QueuedPendingSessionSend[], errorOwner: SessionBrowserErrorOwner): Promise<void> {
    for (let index = 0; index < queuedSends.length; index += 1) {
      const queued = queuedSends[index];
      if (queued === undefined) continue;
      const delivered = await this.deliverQueuedPendingSend(session, machineId, queued, errorOwner);
      if (!delivered) {
        await this.restoreFailedPendingSends(session, machineId, queuedSends.slice(index));
        return;
      }
      this.dropNextQueuedSessionMessage(session.id);
    }
  }

  private async restoreFailedPendingSends(session: SessionInfo, machineId: string, remaining: readonly QueuedPendingSessionSend[]): Promise<void> {
    const cacheKey = machineSessionKey(machineId, session.id);
    const recoveredText = remaining.map((item) => item.text).filter((text) => text !== "").join("\n\n");
    const existingDraft = loadDraft(cacheKey);
    const mergedDraft = existingDraft === "" ? recoveredText : recoveredText === "" ? existingDraft : `${recoveredText}\n\n${existingDraft}`;
    if (mergedDraft !== "") saveDraft(cacheKey, mergedDraft);

    const recoveredAttachments: PendingAttachment[] = [];
    for (const item of remaining) {
      if (item.type !== "prompt" || item.attachments === undefined) continue;
      for (const attachment of item.attachments) {
        recoveredAttachments.push(promptAttachmentToPending(attachment, `recovered-${String(++this.pendingQueuedSendSeq)}`));
      }
    }
    if (recoveredAttachments.length > 0) {
      saveStagedAttachments(cacheKey, [...recoveredAttachments, ...loadStagedAttachments(cacheKey)]);
    }

    const state = this.getState();
    const isSelected = this.isSelectedSessionIdentity(session.id, machineId);
    const draftPersisted = mergedDraft === "" || loadDraft(cacheKey) === mergedDraft;
    // Keep the queued previews if localStorage rejected the write while the
    // session is unselected, so the recovered text remains visible in memory.
    if (session.id in state.clientQueuedSessionMessages && (draftPersisted || isSelected)) {
      this.setState({ clientQueuedSessionMessages: omitKey(state.clientQueuedSessionMessages, session.id) });
    }
    if (isSelected && (recoveredText !== "" || recoveredAttachments.length > 0)) {
      await this.replacePromptEditorText?.({
        machineId,
        sessionId: session.id,
        text: mergedDraft,
        ...(recoveredAttachments.length > 0 ? { reloadAttachments: true } : {}),
      });
    }
  }

  private async deliverQueuedPendingSend(session: SessionInfo, machineId: string, queued: QueuedPendingSessionSend, errorOwner: SessionBrowserErrorOwner): Promise<boolean> {
    if (queued.type === "prompt") return this.deliverPromptToSession(session, queued.text, queued.streamingBehavior, queued.attachments, queued.delivery, queued.folder, machineId, { markSending: true }, errorOwner);
    if (queued.type === "shell") return this.deliverShellToSession(session, queued.text, machineId, { optimisticLine: true }, errorOwner);
    return this.deliverCommandToSession(session, queued.text, machineId, { applyResult: true }, errorOwner);
  }

  private async deliverPromptToSession(session: SessionInfo, text: string, streamingBehavior: "steer" | "followUp" | undefined, attachments: PromptAttachment[] | undefined, delivery: PromptAttachmentDelivery, folder: string | undefined, machineId: string, options: { markSending: boolean }, errorOwner: SessionBrowserErrorOwner): Promise<boolean> {
    const hasAttachments = attachments !== undefined && attachments.length > 0;
    if (options.markSending) this.markSendingPrompt(session.id, true);
    try {
      if (hasAttachments && delivery === "folder") {
        // The composer passes the workspace-effective folder it displayed, so
        // the save destination matches the label for every workspace of the
        // project; the server only re-resolves config when folder is omitted.
        const saved = await this.api.saveAttachments(session, attachments, machineId, folder);
        const references = saved.map((file) => fileCompletionInsertText(file.path, false)).join(" ");
        const body = text === "" ? references : `${text}\n\n${references}`;
        await this.api.prompt(session, body, streamingBehavior, machineId);
      } else {
        await this.api.prompt(session, text, streamingBehavior, machineId, attachments);
      }
      this.markCachedNewSessionPersisted(session);
      return true;
    } catch (error) {
      this.reportSessionError(session, machineId, error, errorOwner);
      return false;
    } finally {
      if (options.markSending) this.markSendingPrompt(session.id, false);
    }
  }

  private async deliverShellToSession(session: SessionInfo, text: string, machineId: string, options: { optimisticLine: boolean }, errorOwner: SessionBrowserErrorOwner): Promise<boolean> {
    if (options.optimisticLine && this.getState().selectedSession?.id === session.id) {
      this.setState({ messages: [...this.getState().messages, textMessage("user", text)] });
    }
    try {
      await this.api.shell(session, text, machineId);
      this.markCachedNewSessionPersisted(session);
      return true;
    } catch (error) {
      if (this.getState().selectedSession?.id === session.id) this.setState({ messages: [...this.getState().messages, textMessage("system", String(error))] });
      this.reportSessionError(session, machineId, error, errorOwner);
      return false;
    }
  }

  private async deliverCommandToSession(session: SessionInfo, text: string, machineId: string, options: { applyResult: boolean; rejectUnsupported?: boolean }, errorOwner: SessionBrowserErrorOwner): Promise<boolean> {
    // Commands are not inserted into the transcript optimistically: a builtin
    // command produces its own result line, and a runtime/skill command is
    // forwarded to the agent, which streams back the canonical (expanded)
    // message. Inserting the raw text here would leave a line that doesn't
    // converge with server history and disappears on reload. Surface the same
    // per-session sending indicator that send() uses for the pre-receipt window.
    const expected = this.navigationSelection();
    this.markSendingPrompt(session.id, true);
    try {
      const result = await this.api.runCommand(session, text, machineId);
      if (options.applyResult && this.isSelectedSessionIdentity(session.id, machineId)) await this.applyCommandResult(result, expected);
      else if (result.type === "select" || result.type === "tree") this.reportSessionError(session, machineId, new PendingSessionError(() => pendingMessages.t("commandInput", { command: text })), errorOwner);
      if (result.type === "unsupported") return options.rejectUnsupported !== true;
      this.markCachedNewSessionPersisted(session);
      return true;
    } catch (error) {
      if (this.getState().selectedSession?.id === session.id) this.setState({ messages: [...this.getState().messages, textMessage("system", String(error))] });
      this.reportSessionError(session, machineId, error, errorOwner);
      return false;
    } finally {
      this.markSendingPrompt(session.id, false);
    }
  }

  private dropNextQueuedSessionMessage(sessionId: string): void {
    const state = this.getState();
    const current = state.clientQueuedSessionMessages[sessionId] ?? [];
    if (current.length === 0) return;
    const remaining = current.slice(1);
    this.setState({ clientQueuedSessionMessages: remaining.length === 0 ? omitKey(state.clientQueuedSessionMessages, sessionId) : { ...state.clientQueuedSessionMessages, [sessionId]: remaining } });
  }

  async respondToCommand(requestId: string, value: string) {
    const state = this.getState();
    const session = state.selectedSession;
    if (!session) return;
    const machineId = selectedMachineId(state);
    const errorOwner = this.captureSessionErrorOwner(session);
    const expected = this.navigationSelection();
    this.setState({ commandDialog: undefined });
    try {
      const result = await this.api.respondToCommand(session, requestId, value, machineId);
      if (!this.isSelectedSessionIdentity(session.id, machineId)) return;
      await this.applyCommandResult(result, expected);
    } catch (error) {
      this.reportSessionError(session, machineId, error, errorOwner);
    }
  }

  cancelCommand() {
    this.setState({ commandDialog: undefined });
  }

  async actOnMessage(entryId: string, action: "fork" | "back"): Promise<void> {
    const state = this.getState();
    const session = state.selectedSession;
    if (session === undefined || session.archived === true || isClientPendingStartSessionInfo(session)) return;
    const machineId = selectedMachineId(state);
    const errorOwner = this.captureSessionErrorOwner(session);
    let result: CommandResult;
    try {
      result = await this.api.runCommand(session, "/tree", machineId);
      if (result.type !== "tree") throw "message" in result
        ? result.presentation === undefined ? new Error(result.message) : new CommandResultError(result.presentation)
        : new HistoryActionError("historyUnavailable");
      if (!result.tree.nodes.some((node) => node.id === entryId)) throw new HistoryActionError("messageUnavailable");
    } catch (error) {
      this.reportSessionError(session, machineId, error, errorOwner);
      throw error;
    }
    if (!this.isSelectedSessionIdentity(session.id, machineId)) return;
    if (action === "fork") await this.forkSessionTree(entryId, result.tree, true);
    else await this.navigateSessionTree(entryId, { mode: "none" }, result.tree, true);
  }

  async navigateTree(targetId: string, summary: SessionTreeSummaryChoice): Promise<SessionTreeNavigateResult> {
    return this.navigateSessionTree(targetId, summary, this.getState().treeDialog);
  }

  private async navigateSessionTree(targetId: string, summary: SessionTreeSummaryChoice, tree: SessionTreeSnapshot | undefined, retainCheckpoint?: boolean): Promise<SessionTreeNavigateResult> {
    const state = this.getState();
    const session = state.selectedSession;
    if (session === undefined || tree === undefined || session.archived === true || isClientPendingStartSessionInfo(session)) {
      throw new HistoryActionError("treeUnavailable");
    }

    const machineId = selectedMachineId(state);
    const errorOwner = this.captureSessionErrorOwner(session);
    const pending = { machineId, sessionId: session.id };
    this.setTreeActionPending(pending, true);
    try {
      const result = await this.api.navigateTree(session, { targetId, expectedLeafId: tree.activeLeafId, summary,
        ...(retainCheckpoint === undefined ? {} : { retainCheckpoint }),
      }, machineId);
      await this.applySessionTreeNavigationResult(session, machineId, result, tree);
      return result;
    } catch (error) {
      this.reportSessionError(session, machineId, error, errorOwner);
      throw error;
    } finally {
      this.setTreeActionPending(pending, false);
    }
  }

  private async applySessionTreeNavigationResult(session: SessionInfo, machineId: string, result: SessionTreeNavigateResult, tree?: SessionTreeSnapshot): Promise<void> {
    if (result.cancelled) return;

    const cacheKey = machineSessionKey(machineId, session.id);
    const editorText = result.editorText;
    if (editorText !== undefined) saveDraft(cacheKey, editorText);
    this.transcripts.discard(cacheKey);

    // A user can reselect the same session while the request is in flight. Its
    // sequence changes, but the server mutation still belongs to the selected
    // identity and requires a fresh authoritative branch read.
    if (!this.isSelectedSessionIdentity(session.id, machineId)) return;
    this.clearPendingUpdates();
    // Only editable targets return editor text. Other history navigation keeps
    // the draft; refresh history either way, even if editor replacement fails.
    const editorReplacement = (async () => {
      if (editorText !== undefined) {
        await this.replacePromptEditorText?.({ machineId, sessionId: session.id, text: editorText });
      }
    })();
    // Keep the subscription and selection identity during same-session reads.
    const [replacement, refresh] = await Promise.allSettled([
      editorReplacement,
      this.requestSelectedSessionRefresh({
        session, machineId, selectionSeq: this.selectionSeq, errorOwner: this.captureSessionErrorOwner(session),
      }),
    ]);
    if (!this.isSelectedSessionIdentity(session.id, machineId)) return;
    if (replacement.status === "rejected") throw replacement.reason;
    if (refresh.status === "rejected") throw refresh.reason;
    if (this.isSelectedSessionIdentity(session.id, machineId) && this.getState().treeDialog === tree) this.setState({ treeDialog: undefined });
  }

  async forkFromTree(entryId: string): Promise<SessionTreeForkResult> {
    return this.forkSessionTree(entryId, this.getState().treeDialog);
  }

  private async forkSessionTree(entryId: string, tree: SessionTreeSnapshot | undefined, retainCheckpoint?: boolean): Promise<SessionTreeForkResult> {
    const state = this.getState();
    const session = state.selectedSession;
    if (session === undefined || tree === undefined || session.archived === true || isClientPendingStartSessionInfo(session)) {
      throw new HistoryActionError("treeUnavailable");
    }

    const machineId = selectedMachineId(state);
    const errorOwner = this.captureSessionErrorOwner(session);
    const expected = this.navigationSelection();
    const pending = { machineId, sessionId: session.id };
    this.setTreeActionPending(pending, true);
    try {
      const result = await this.api.forkTree(session, { entryId, expectedLeafId: tree.activeLeafId,
        ...(retainCheckpoint === undefined ? {} : { retainCheckpoint }),
      }, machineId);
      await this.applySessionTreeForkResult(session, machineId, result, expected, tree);
      return result;
    } catch (error) {
      this.reportSessionError(session, machineId, error, errorOwner);
      throw error;
    } finally {
      this.setTreeActionPending(pending, false);
    }
  }

  private async applySessionTreeForkResult(session: SessionInfo, machineId: string, result: SessionTreeForkResult, expected: NavigationSelection, tree?: SessionTreeSnapshot): Promise<void> {
    if (result.cancelled) return;

    const originalCacheKey = machineSessionKey(machineId, session.id);
    const forked = result.session;
    if (forked.id === session.id) {
      await this.applySessionTreeNavigationResult(session, machineId, { cancelled: false,
        ...(result.promptDraft === undefined ? {} : { editorText: result.promptDraft }),
      }, tree);
      return;
    }
    // The draft belongs to the forked session file; the original keeps its own.
    if (result.promptDraft !== undefined) {
      saveDraft(machineSessionKey(machineId, forked.id), result.promptDraft);
    }
    // The daemon replaced the runtime behind the original session identity with
    // the fork while the request was in flight, so any cached projection of the
    // original transcript is suspect; drop it so a later reselection reads the
    // untouched original file authoritatively.
    this.transcripts.discard(originalCacheKey);

    // The fork happened regardless, but the list/selection update belongs to
    // whoever owns the selection now; a changed selection may already reflect it.
    if (!this.isSelectedSessionIdentity(session.id, machineId)) return;
    const sessions = [forked, ...this.getState().sessions.filter((candidate) => candidate.id !== forked.id)];
    this.setState({ sessions });
    if (this.navigateToSession !== undefined) {
      const navigated = await this.navigateToSession(forked, { expected });
      if (navigated && this.isSelectedSessionIdentity(forked.id, machineId) && this.getState().treeDialog === tree) this.setState({ treeDialog: undefined });
    } else {
      this.setState({ treeDialog: undefined });
      await this.selectSession(forked);
    }
  }

  async abortTreeNavigation(): Promise<void> {
    const state = this.getState();
    const session = state.selectedSession;
    if (session === undefined || state.treeDialog === undefined || isClientPendingStartSessionInfo(session)) return;
    const machineId = selectedMachineId(state);
    const errorOwner = this.captureSessionErrorOwner(session);
    try {
      await this.api.abort(session, machineId);
    } catch (error) {
      this.reportSessionError(session, machineId, error, errorOwner);
      throw error;
    }
  }

  closeTreeDialog(): void {
    this.setState({ treeDialog: undefined });
  }

  applySessionStatus(status: SessionStatus): void {
    this.applyStatus(status);
  }

  private invalidateSessionTree(): void {
    const state = this.getState();
    const session = state.selectedSession;
    const machineId = selectedMachineId(state);
    if (session === undefined || !this.isSelectedSessionIdentity(session.id, machineId)) return;
    this.transcripts.discard(machineSessionKey(machineId, session.id));
    this.clearPendingUpdates();
    void this.refreshSelectedSession(session.id);

    // Retire the separately loaded picker rather than issuing /tree while the
    // extension command may still be active. Explicit HTTP actions own their
    // busy picker until their response has applied the requested change.
    if (state.treeDialog !== undefined && !this.hasPendingTreeAction(machineId, session.id)) {
      this.setState({ treeDialog: undefined });
    }
  }

  private setTreeActionPending(target: PromptChipTarget, pending: boolean): void {
    if (this.disposed) return;
    const actions = this.getState().pendingTreeActions;
    this.setState({ pendingTreeActions: pending ? [...actions, target] : actions.filter((action) => action !== target) });
  }

  private hasPendingTreeAction(machineId: string, sessionId: string): boolean {
    return this.getState().pendingTreeActions.some((pending) => pending.machineId === machineId && pending.sessionId === sessionId);
  }

  async archiveSession(session = this.getState().selectedSession) {
    if (!session) return;
    const status = this.statusForSession(session);
    if (isTransientNewSessionInfo(session, status)) {
      await this.deleteCachedNewSession(session);
      return;
    }
    if (!isArchivableSessionInfo(session, status)) return;
    const machineId = selectedMachineId(this.getState());
    const errorOwner = this.captureSessionErrorOwner(session);
    try {
      await this.api.archive(session, machineId);
      const state = this.getState();
      const sessions = markSessionArchived(state.sessions, session.id, new Date().toISOString());
      const selectionChange = selectionAfterArchivingSession(this.automaticSessionCandidates(sessions), state.selectedSession?.id, session.id);
      this.setState({ sessions });
      const expected = this.navigationSelection();

      if (selectionChange.type === "select") await this.selectSessionAfterNavigation(selectionChange.session, expected);
      else if (selectionChange.type === "clear") await this.clearSessionAfterNavigation(expected);
    } catch (error) {
      this.reportSessionError(session, machineId, error, errorOwner);
    }
  }

  async archiveSessionWithDescendants(session = this.getState().selectedSession) {
    if (session === undefined || !isArchivableSessionInfo(session, this.statusForSession(session))) return;
    const machineId = selectedMachineId(this.getState());
    const errorOwner = this.captureSessionErrorOwner(session);
    try {
      const response = await this.api.archiveWithDescendants(session, machineId);
      const archivedIds = response.sessionIds !== undefined && response.sessionIds.length > 0 ? response.sessionIds : [session.id];
      const state = this.getState();
      const sessions = markSessionsArchived(state.sessions, archivedIds, new Date().toISOString());
      const selectionChange = selectionAfterArchivingSessions(this.automaticSessionCandidates(sessions), state.selectedSession?.id, archivedIds);
      this.setState({ sessions });
      const expected = this.navigationSelection();

      if (selectionChange.type === "select") await this.selectSessionAfterNavigation(selectionChange.session, expected);
      else if (selectionChange.type === "clear") await this.clearSessionAfterNavigation(expected);
    } catch (error) {
      this.reportSessionError(session, machineId, error, errorOwner);
    }
  }

  async archiveSessions(sessions: readonly SessionInfo[]): Promise<void> {
    const candidates = uniqueSessionsById(sessions).filter((session) => isArchivableSessionInfo(session, this.statusForSession(session)));
    if (candidates.length === 0) return;
    const fallbackSession = candidates[0];
    if (fallbackSession === undefined) return;
    const machineId = selectedMachineId(this.getState());
    const originWorkspace = this.getState().selectedWorkspace;
    const errorOwner = this.captureSessionErrorOwner(fallbackSession, originWorkspace);

    try {
      const { succeededIds: archivedIds, failures, generatedAt } = await this.archiveSessionBatch(candidates, machineId);
      if (archivedIds.length > 0) {
        const state = this.getState();
        const nextSessions = markSessionsArchived(state.sessions, archivedIds, generatedAt ?? new Date().toISOString());
        const selectionChange = selectionAfterArchivingSessions(this.automaticSessionCandidates(nextSessions), state.selectedSession?.id, archivedIds);
        this.setState({ sessions: nextSessions });
        const expected = this.navigationSelection();

        if (selectionChange.type === "select") await this.selectSessionAfterNavigation(selectionChange.session, expected);
        else if (selectionChange.type === "clear") await this.clearSessionAfterNavigation(expected);
      }
      this.applyBulkSessionFailures("archive", failures, machineId, originWorkspace, fallbackSession, errorOwner);
    } catch (error) {
      this.reportWorkspaceOrSessionError(originWorkspace, fallbackSession, machineId, new SessionFeedbackError(() => feedbackMessages.t("archiveFailure", { detail: errorMessage(error) })), errorOwner);
    }
  }

  async deleteArchivedSessions(sessions: readonly SessionInfo[]): Promise<void> {
    const candidates = uniqueSessionsById(sessions).filter((session) => session.archived === true);
    if (candidates.length === 0) return;
    const fallbackSession = candidates[0];
    if (fallbackSession === undefined) return;

    const machineId = selectedMachineId(this.getState());
    const originWorkspace = this.getState().selectedWorkspace;
    const errorOwner = this.captureSessionErrorOwner(fallbackSession, originWorkspace);
    try {
      const { succeededIds: deletedIds, failures } = await this.deleteArchivedSessionBatch(candidates, machineId);
      if (deletedIds.length > 0) {
        const deletedIdSet = new Set(deletedIds);
        const state = this.getState();
        const nextSessions = state.sessions.filter((session) => !deletedIdSet.has(session.id));
        this.setState({ sessions: nextSessions });
        if (state.selectedSession !== undefined && deletedIdSet.has(state.selectedSession.id)) {
          const expected = this.navigationSelection();
          const next = this.automaticReplacementSession(nextSessions);
          if (next !== undefined) await this.selectSessionAfterNavigation(next, expected);
          else await this.clearSessionAfterNavigation(expected);
        }
      }
      this.applyBulkSessionFailures("delete", failures, machineId, originWorkspace, fallbackSession, errorOwner);
    } catch (error) {
      this.reportWorkspaceOrSessionError(originWorkspace, fallbackSession, machineId, new SessionFeedbackError(() => feedbackMessages.t("deleteFailure", { detail: errorMessage(error) })), errorOwner);
    }
  }

  private async archiveSessionBatch(sessions: readonly SessionInfo[], machineId: string): Promise<BulkSessionMutationResult> {
    const response = await this.api.archiveMany(sessions, machineId);
    return { succeededIds: response.archivedSessionIds, failures: bulkFailureMessages(response.failures), generatedAt: response.generatedAt };
  }

  private async deleteArchivedSessionBatch(sessions: readonly SessionInfo[], machineId: string): Promise<BulkSessionMutationResult> {
    const response = await this.api.deleteArchivedMany(sessions, machineId);
    return { succeededIds: response.deletedSessionIds, failures: bulkFailureMessages(response.failures) };
  }

  async applySessionCleanupResult(result: SessionCleanupExecuteResponse, machineId = selectedMachineId(this.getState())): Promise<void> {
    if (selectedMachineId(this.getState()) !== machineId) return;
    const archivedIds = result.archivedSessionIds;
    const deletedIds = result.deletedSessionIds;
    if (archivedIds.length > 0 || deletedIds.length > 0) {
      const state = this.getState();
      const deletedIdSet = new Set(deletedIds);
      const affectedIds = [...archivedIds, ...deletedIds];
      const nextSessions = markSessionsArchived(state.sessions, archivedIds, result.generatedAt).filter((session) => !deletedIdSet.has(session.id));
      const selectedAffected = state.selectedSession !== undefined && affectedIds.includes(state.selectedSession.id);
      this.setState({
        sessions: nextSessions,
        sessionStatuses: omitKeys(state.sessionStatuses, affectedIds),
        sessionActivities: omitKeys(state.sessionActivities, affectedIds),
        ...(selectedAffected ? { status: undefined, activity: undefined, extensionDisplay: [], pendingDialogs: [], closedDialogs: [] } : {}),
      });
      const expected = this.navigationSelection();

      if (state.selectedSession !== undefined && deletedIdSet.has(state.selectedSession.id)) {
        const next = this.automaticReplacementSession(nextSessions);
        if (next !== undefined) await this.selectSessionAfterNavigation(next, expected);
        else await this.clearSessionAfterNavigation(expected);
      } else {
        const selectionChange = selectionAfterArchivingSessions(this.automaticSessionCandidates(nextSessions), state.selectedSession?.id, archivedIds);
        if (selectionChange.type === "select") await this.selectSessionAfterNavigation(selectionChange.session, expected);
        else if (selectionChange.type === "clear") await this.clearSessionAfterNavigation(expected);
      }
    }
    await this.refreshCurrentWorkspaceSessions(machineId);
  }

  async refreshCurrentWorkspaceSessions(machineId = selectedMachineId(this.getState()), options?: { recoverNetwork?: boolean }): Promise<void> {
    const workspace = this.getState().selectedWorkspace;
    if (workspace === undefined) return;
    const navigation = this.beginNavigationOperation?.(["machine", "project", "workspace"]);
    const isCurrent = () => !this.disposed
      && navigationIsCurrent(navigation)
      && selectedMachineId(this.getState()) === machineId
      && this.getState().selectedWorkspace?.id === workspace.id
      && this.getState().selectedWorkspace?.projectId === workspace.projectId
      && this.getState().selectedWorkspace?.path === workspace.path;
    const scope = workspaceBrowserErrorScope(machineId, workspace.projectId, workspace.id);
    try {
      await this.workspaceSessionRefreshes.request(JSON.stringify([machineId, workspace.projectId, workspace.id]), async () => {
        if (!isCurrent()) return;
        const recoveryError = this.browserErrors.captureRecovery(scope, "workspace-sessions-refresh");
        const read = () => this.api.sessions(workspace.path, machineId);
        const loaded = options?.recoverNetwork === true ? await readWithNetworkRecovery(read, isCurrent) : await read();
        if (loaded === undefined || !isCurrent()) return;
        this.browserErrors.clearRecovered(recoveryError);
        const listedSessions = mergeCachedNewSessions(workspace.path, loaded, machineId)
          .filter((session) => !this.isSuppressedCreatedSession(session, machineId));
        const sessions = this.mergePendingStartSessions(workspace.path, listedSessions, machineId);
        const selectedSession = this.getState().selectedSession;
        this.setState({ sessions });
        const expected = this.navigationSelection();
        if (selectedSession === undefined) return;
        const refreshedSelected = sessions.find((session) => session.id === selectedSession.id);
        if (refreshedSelected !== undefined) {
          if (selectedSession.archived !== true && refreshedSelected.archived === true) {
            // External lifecycle commands retire the live binding just like native archive.
            const change = selectionAfterArchivingSession(this.automaticSessionCandidates(sessions), selectedSession.id, selectedSession.id);
            if (change.type === "select") await this.selectSessionAfterNavigation(change.session, expected);
            else if (change.type === "clear") await this.clearSessionAfterNavigation(expected);
          } else if (selectedSession.archived === true && refreshedSelected.archived !== true) {
            await this.selectSessionAfterNavigation(refreshedSelected, expected);
          } else if (refreshedSelected !== selectedSession) this.setState({ selectedSession: refreshedSelected });
          return;
        }
        const next = this.automaticReplacementSession(sessions);
        if (next !== undefined) await this.selectSessionAfterNavigation(next, expected);
        else await this.clearSessionAfterNavigation(expected);
      });
    } catch (error) {
      if (options?.recoverNetwork === true && !isCurrent()) return;
      if (error instanceof NetworkRequestError) {
        this.browserErrors.reportLocalized(scope, () => feedbackMessages.t("sessionListRefresh"), "workspace-sessions-refresh");
      } else {
        this.reportWorkspaceError(workspace, machineId, error);
      }
    }
  }

  async deleteCachedNewSession(session = this.getState().selectedSession) {
    if (session === undefined || !isTransientNewSessionInfo(session, this.statusForSession(session))) return;
    const pendingStart = isClientPendingStartSessionInfo(session) ? this.pendingSessionStarts.get(session.id) : undefined;
    if (pendingStart !== undefined) {
      pendingStart.discarded = true;
      pendingStart.queuedSends = [];
    }
    else {
      void this.api.stop(session, selectedMachineId(this.getState())).catch(() => {
        // Best-effort cleanup for transient sessions that may not exist server-side anymore.
      });
    }
    forgetCachedNewSession(session.id, selectedMachineId(this.getState()));
    clearDraft(this.sessionCacheKey(session.id));
    clearStagedAttachments(this.sessionCacheKey(session.id));
    const state = this.getState();
    const sessions = state.sessions.filter((candidate) => candidate.id !== session.id);
    this.setState({
      sessions,
      sessionStatuses: omitKey(state.sessionStatuses, session.id),
      sessionActivities: omitSessionActivity(state.sessionActivities, session.id),
      sendingPrompts: omitKey(state.sendingPrompts, session.id),
      clientQueuedSessionMessages: omitKey(state.clientQueuedSessionMessages, session.id),
    });
    const expected = this.navigationSelection();
    if (this.getState().selectedSession?.id !== session.id) return;
    const next = this.automaticReplacementSession(sessions);
    if (next !== undefined) await this.selectSessionAfterNavigation(next, expected);
    else await this.clearSessionAfterNavigation(expected);
  }

  async restoreSession(session = this.getState().selectedSession): Promise<SessionInfo | undefined> {
    if (!session) return;
    const machineId = selectedMachineId(this.getState());
    const errorOwner = this.captureSessionErrorOwner(session);
    const selectionSeq = this.selectionSeq;
    const navigation = this.beginNavigationOperation?.(SESSION_RESTORE_SCOPE);
    try {
      await this.api.restore(session, machineId);
    } catch (error) {
      // The restore result must not mutate stale selection state, but its
      // scoped failure remains attributable to the originating session.
      this.reportSessionError(session, machineId, error, errorOwner);
      return;
    }

    // Restore changes session metadata, not the route surface. A view/tool
    // change must therefore not strand the selected session merely because a
    // route-navigation callback would reject its older surface expectation.
    if (!this.isCurrentRestoreOperation(machineId, selectionSeq, navigation)) return;
    const restored = { ...session };
    delete restored.archived;
    delete restored.archivedAt;
    const state = this.getState();
    const wasSelected = state.selectedSession?.id === restored.id;
    // Match the server listing order instead of retaining the archived row's position.
    const sessions = state.sessions
      .map((candidate) => candidate.id === restored.id ? restored : candidate)
      .sort((a, b) => Number(a.archived === true) - Number(b.archived === true)
        || Date.parse(b.modified) - Date.parse(a.modified));
    this.setState({ sessions, selectedSession: wasSelected ? restored : state.selectedSession });
    if (wasSelected) {
      await this.selectSession(restored, {
        updateUrl: false,
        ...(navigation === undefined ? {} : { navigation }),
      });
    }
    return restored;
  }

  async reloadSession(session = this.getState().selectedSession) {
    if (session === undefined || !isArchivableSessionInfo(session, this.statusForSession(session))) return;
    const machineId = selectedMachineId(this.getState());
    const errorOwner = this.captureSessionErrorOwner(session);
    try {
      await this.api.reloadSession(session, machineId);
      this.transcripts.discard(this.sessionCacheKey(session.id));
      if (this.getState().selectedSession?.id === session.id) {
        await this.selectSession(session, { updateUrl: false });
      }
    } catch (error) {
      this.reportSessionError(session, machineId, error, errorOwner);
    }
  }

  async renameSession(session: SessionRef, name: string, machineId: string): Promise<void> {
    await this.api.setSessionName(session, name, machineId);
    // Live events update connected clients; refresh the listing in case we missed
    // the event. A failed refresh must not make a successful save look like it failed.
    if (selectedMachineId(this.getState()) === machineId) void this.refreshCurrentWorkspaceSessions(machineId);
  }

  async detachParent(session = this.getState().selectedSession) {
    if (session?.parentSessionPath === undefined) return;
    const machineId = selectedMachineId(this.getState());
    const errorOwner = this.captureSessionErrorOwner(session);
    try {
      await this.api.detachParent(session, machineId);
      const detached = { ...session };
      delete detached.parentSessionPath;
      delete detached.agentSubsession;
      this.replaceSession(detached);
    } catch (error) {
      this.reportSessionError(session, machineId, error, errorOwner);
    }
  }

  async listModels() {
    const session = this.getState().selectedSession;
    if (!session || session.archived === true) return [];
    const machineId = selectedMachineId(this.getState());
    const errorOwner = this.captureSessionErrorOwner(session);
    try {
      return (await this.api.models(session, machineId)).models;
    } catch (error) {
      this.reportSessionError(session, machineId, error, errorOwner);
      return [];
    }
  }

  async listModelCatalog(): Promise<SessionModelCatalogResponse> {
    const session = this.getState().selectedSession;
    if (!session || session.archived === true) return { models: [] };
    const machineId = selectedMachineId(this.getState());
    const errorOwner = this.captureSessionErrorOwner(session);
    try {
      return await this.api.modelCatalog(session, machineId);
    } catch (error) {
      this.reportSessionError(session, machineId, error, errorOwner);
      return { models: [] };
    }
  }

  /**
   * Toggle one model's membership in pi's enabled-models scope. Returns the
   * updated catalog on success and `undefined` on failure, so the caller can
   * leave (or revert) the row's control when the edit did not apply.
   */
  async setModelEnabled(provider: string, modelId: string, enabled: boolean): Promise<SessionModelCatalogResponse | undefined> {
    const session = this.getState().selectedSession;
    if (!session || session.archived === true) return undefined;
    const machineId = selectedMachineId(this.getState());
    const errorOwner = this.captureSessionErrorOwner(session);
    try {
      return await this.api.setModelEnabled(session, provider, modelId, enabled, machineId);
    } catch (error) {
      this.reportSessionError(session, machineId, error, errorOwner);
      return undefined;
    }
  }

  /** Atomically change availability mode or apply a manual-selection preset. */
  async setModelScope(mode: SessionModelScopeMode): Promise<SessionModelCatalogResponse | undefined> {
    const state = this.getState();
    const session = state.selectedSession;
    if (!session || session.archived === true) return undefined;
    const machineId = selectedMachineId(state);
    const errorOwner = this.captureSessionErrorOwner(session);
    try {
      return await this.api.setModelScope(session, mode, machineId);
    } catch (error) {
      this.reportSessionError(session, machineId, error, errorOwner);
      return undefined;
    }
  }

  async getSessionDefaults() {
    const session = this.getState().selectedSession;
    if (!session || session.archived === true) return undefined;
    const machineId = selectedMachineId(this.getState());
    const errorOwner = this.captureSessionErrorOwner(session);
    try {
      return await this.api.getSessionDefaults(session, machineId);
    } catch (error) {
      this.reportSessionError(session, machineId, error, errorOwner);
      return undefined;
    }
  }

  async setSessionDefaults(defaults: Parameters<typeof defaultApi.setSessionDefaults>[1]) {
    const session = this.getState().selectedSession;
    if (!session || session.archived === true) return undefined;
    const machineId = selectedMachineId(this.getState());
    const errorOwner = this.captureSessionErrorOwner(session);
    try {
      return await this.api.setSessionDefaults(session, defaults, machineId);
    } catch (error) {
      this.reportSessionError(session, machineId, error, errorOwner);
      return undefined;
    }
  }

  private async updateModelSettings(sessionId: string, mutate: () => Promise<SessionStatus>): Promise<void> {
    const pending = this.pendingStatusBySession.get(sessionId);
    const selection = this.selectionSeq;
    const status = await mutate();
    if (selection !== this.selectionSeq || this.disposed) return;
    if (status.statusRevision && this.subscription.source !== undefined && status.statusRevision.source !== this.subscription.source) return;
    const queued = this.pendingStatusBySession.get(sessionId);
    if (olderStatus(status, queued)) return;
    // Legacy daemons have no revision: only the pre-request frame is known
    // to precede the response. Never discard an unversioned replacement.
    if (queued && (queued === pending || olderStatus(queued, status))) this.pendingStatusBySession.delete(sessionId);
    this.applyStatus(status);
  }

  async setModel(provider: string, modelId: string) {
    const session = this.getState().selectedSession;
    if (!session || session.archived === true) return;
    const machineId = selectedMachineId(this.getState());
    const errorOwner = this.captureSessionErrorOwner(session);
    try {
      await this.updateModelSettings(session.id, () => this.api.setModel(session, provider, modelId, machineId));
      await this.refreshAvailableThinkingLevels();
    } catch (error) {
      this.reportSessionError(session, machineId, error, errorOwner);
    }
  }

  async cycleModel(direction: "forward" | "backward") {
    const session = this.getState().selectedSession;
    if (!session || session.archived === true) return;
    const machineId = selectedMachineId(this.getState());
    const errorOwner = this.captureSessionErrorOwner(session);
    try {
      await this.updateModelSettings(session.id, () => this.api.cycleModel(session, direction, machineId));
      await this.refreshAvailableThinkingLevels();
    } catch (error) {
      this.reportSessionError(session, machineId, error, errorOwner);
    }
  }

  async listThinkingLevels(isCurrent = () => true) {
    const session = this.getState().selectedSession;
    if (!session || session.archived === true) return [];
    const machineId = selectedMachineId(this.getState());
    const errorOwner = this.captureSessionErrorOwner(session);
    try {
      return (await this.api.thinkingLevels(session, machineId)).levels;
    } catch (error) {
      if (isCurrent()) this.reportSessionError(session, machineId, error, errorOwner);
      return [];
    }
  }

  /** Refresh the available thinking levels for the selected session's model. */
  async refreshAvailableThinkingLevels() {
    const request = ++this.thinkingLevelsRequest;
    const session = this.getState().selectedSession;
    if (!session || session.archived === true) {
      if (this.getState().availableThinkingLevels.length > 0) this.setState({ availableThinkingLevels: [] });
      return;
    }
    const selection = this.selectionSeq;
    const machineId = selectedMachineId(this.getState());
    const current = () => request === this.thinkingLevelsRequest && this.isCurrentSessionSelection(session.id, machineId, selection);
    const levels = await this.listThinkingLevels(current);
    if (current()) this.setState({ availableThinkingLevels: levels });
  }

  async setThinkingLevel(level: string) {
    const session = this.getState().selectedSession;
    if (!session || session.archived === true) return;
    const machineId = selectedMachineId(this.getState());
    const errorOwner = this.captureSessionErrorOwner(session);
    try {
      await this.updateModelSettings(session.id, () => this.api.setThinkingLevel(session, level, machineId));
    } catch (error) {
      this.reportSessionError(session, machineId, error, errorOwner);
    }
  }

  async cycleThinkingLevel() {
    const session = this.getState().selectedSession;
    if (!session || session.archived === true) return;
    const machineId = selectedMachineId(this.getState());
    const errorOwner = this.captureSessionErrorOwner(session);
    try {
      await this.updateModelSettings(session.id, () => this.api.cycleThinkingLevel(session, machineId));
    } catch (error) {
      this.reportSessionError(session, machineId, error, errorOwner);
    }
  }

  async mutateQueuedMessage(action: "remove" | "edit" | "toggle", index: number, expectedQueue: QueuedSessionMessage[]): Promise<void> {
    const state = this.getState();
    const session = state.selectedSession;
    if (session === undefined || session.archived === true || isClientPendingStartSessionInfo(session)) return;
    const machineId = selectedMachineId(state);
    const errorOwner = this.captureSessionErrorOwner(session);
    const selectionSeq = this.selectionSeq;
    try {
      const status = await this.api.mutateQueuedMessage(session, { action, index, expectedQueue }, machineId);
      if (action === "edit") {
        const text = expectedQueue[index]?.text ?? "";
        saveDraft(machineSessionKey(machineId, session.id), text);
        if (this.isCurrentSessionSelection(session.id, machineId, selectionSeq)) {
          await this.replacePromptEditorText?.({ machineId, sessionId: session.id, text });
        }
      }
      if (this.isCurrentSessionSelection(session.id, machineId, selectionSeq)) this.applyStatus(status);
    } catch (error) {
      this.reportSessionError(session, machineId, error, errorOwner);
    }
  }

  async clearServerQueue() {
    const state = this.getState();
    const session = state.selectedSession;
    if (session === undefined || session.archived === true || isClientPendingStartSessionInfo(session)) return;
    const machineId = selectedMachineId(state);
    const errorOwner = this.captureSessionErrorOwner(session);
    const selectionSeq = this.selectionSeq;
    try {
      const status = await this.api.clearQueue(session, machineId);
      if (this.isCurrentSessionSelection(session.id, machineId, selectionSeq)) this.applyStatus(status);
    } catch (error) {
      this.reportSessionError(session, machineId, error, errorOwner);
    }
  }

  async dismissWarning(dismissId: string) {
    const state = this.getState();
    const session = state.selectedSession;
    if (session === undefined || isClientPendingStartSessionInfo(session)) return;
    const machineId = selectedMachineId(state);
    const errorOwner = this.captureSessionErrorOwner(session);
    const selectionSeq = this.selectionSeq;
    try {
      const status = await this.api.dismissWarning(session, dismissId, machineId);
      if (this.isCurrentSessionSelection(session.id, machineId, selectionSeq)) this.applyStatus(status);
    } catch (error) {
      this.reportSessionError(session, machineId, error, errorOwner);
    }
  }

  /** Append the human's answers to a recorded question set. */
  submitAsk(askId: string, submission: AskUserSubmission): Promise<void> {
    return this.sendAskResponse(askId, (session, machineId) => this.api.submitAsk(session, askId, submission, machineId));
  }

  /** Record that the human skipped a question set. */
  cancelAsk(askId: string): Promise<void> {
    return this.sendAskResponse(askId, (session, machineId) => this.api.cancelAsk(session, askId, machineId));
  }

  /** Send the value the user gave for one of the session's open extension dialogs. */
  answerDialog(dialogId: string, value: ExtensionDialogAnswer): Promise<void> {
    return this.closeOpenDialog(dialogId, (session, machineId) => this.api.answerDialog(session, dialogId, value, machineId));
  }

  /** Close one of the session's open extension dialogs without answering it. */
  cancelDialog(dialogId: string): Promise<void> {
    return this.closeOpenDialog(dialogId, (session, machineId) => this.api.cancelDialog(session, dialogId, machineId));
  }

  private async closeOpenDialog(dialogId: string, close: (session: SessionInfo, machineId: string) => Promise<ExtensionDialogCloseResponse>): Promise<void> {
    const state = this.getState();
    const session = state.selectedSession;
    if (session === undefined || session.archived === true) return;
    if (isClientPendingStartSessionInfo(session)) {
      await this.closePendingStartDialog(session, dialogId, close);
      return;
    }
    const machineId = selectedMachineId(state);
    const errorOwner = this.captureSessionErrorOwner(session);
    const selectionSeq = this.selectionSeq;
    try {
      const response = await close(session, machineId);
      if (!this.isCurrentSessionSelection(session.id, machineId, selectionSeq)) return;
      // When this call closed the dialog, its outcome is recorded right away so
      // the card shows what the user gave; the daemon's dialog.closed event
      // then finds the dialog already closed here and stays a no-op.
      const outcome: ExtensionDialogOutcome | undefined = response.outcome;
      if (outcome !== undefined) {
        const dialog = this.getState().pendingDialogs.find((pending) => pending.dialogId === outcome.dialogId);
        if (dialog !== undefined) this.recordClosedDialog({ dialog, reason: outcome.reason, ...(outcome.answer === undefined ? {} : { answer: outcome.answer }) });
      }
      // Both outcomes carry the recomputed status, so no follow-up status
      // request is needed to learn what the session's open dialogs are now.
      this.applyStatus(response.sessionStatus);
    } catch (error) {
      this.reportSessionError(session, machineId, error, errorOwner);
    }
  }

  /**
   * Answer or cancel a `session_start` dialog from the startup view. The row
   * is still the pending start, but the dialog belongs to the constructing
   * backend session the startup events named, so the close goes out under the
   * real id — the only route the daemon can serve before readiness.
   */
  private async closePendingStartDialog(session: ClientPendingStartSessionInfo, dialogId: string, close: (session: SessionInfo, machineId: string) => Promise<ExtensionDialogCloseResponse>): Promise<void> {
    const pending = this.pendingSessionStarts.get(session.id);
    const backendSessionId = pending?.backendSessionId;
    // Without the real id there is no route to answer through — and no way a
    // dialog card could be on screen yet either.
    if (pending === undefined || backendSessionId === undefined) return;
    const errorOwner = this.captureSessionErrorOwner(session, pending.originWorkspace);
    const selectionSeq = this.selectionSeq;
    try {
      const response = await close({ ...session, id: backendSessionId }, pending.machineId);
      if (selectionSeq !== this.selectionSeq || this.getState().selectedSession?.id !== session.id) return;
      // Same outcome-first ordering as the ready-session path: the card shows
      // what the user gave, and the daemon's dialog.closed frame then finds
      // the dialog already closed here and stays a no-op.
      const outcome: ExtensionDialogOutcome | undefined = response.outcome;
      if (outcome !== undefined) {
        const dialog = this.getState().pendingDialogs.find((candidate) => candidate.dialogId === outcome.dialogId);
        if (dialog !== undefined) this.recordClosedDialog({ dialog, reason: outcome.reason, ...(outcome.answer === undefined ? {} : { answer: outcome.answer }) });
      }
      this.applyPendingStartStatus(pending, response.sessionStatus);
    } catch (error) {
      this.reportSessionError(session, pending.machineId, error, errorOwner);
    }
  }

  private async sendAskResponse(askId: string, send: (session: SessionInfo, machineId: string) => Promise<SessionStatus>): Promise<void> {
    const state = this.getState();
    const session = state.selectedSession;
    if (session === undefined || session.archived === true || isClientPendingStartSessionInfo(session)) return;
    const machineId = selectedMachineId(state);
    const errorOwner = this.captureSessionErrorOwner(session);
    const selectionSeq = this.selectionSeq;
    try {
      const status = await send(session, machineId);
      clearAskDraft(machineSessionKey(machineId, session.id), askId);
      if (this.isCurrentSessionSelection(session.id, machineId, selectionSeq)) this.applyStatus(status);
    } catch (error) {
      this.reportSessionError(session, machineId, error, errorOwner);
    }
  }

  async stopActiveWork() {
    const session = this.getState().selectedSession;
    if (!session) return;
    const machineId = selectedMachineId(this.getState());
    const errorOwner = this.captureSessionErrorOwner(session);
    try {
      await this.api.abort(session, machineId);
    } catch (error) {
      this.reportSessionError(session, machineId, error, errorOwner);
    }
  }

  resumeSelectedSession(options?: { reconnect?: boolean }): Promise<void> {
    const session = this.getState().selectedSession;
    if (this.disposed || this.selectedSessionLoadDeferred || session === undefined
      || session.archived === true || isClientPendingStartSessionInfo(session)) return Promise.resolve();
    if (this.selectedSessionSubscriptionSeq !== this.selectionSeq) {
      // close() is terminal: reconnect cannot revive an abandoned join. Start
      // from the current selection, never from the retired join's captured row.
      if (!this.isChatVisible() || !this.canRejoinSelectedSession()) return Promise.resolve();
      const navigation = this.beginNavigationOperation?.(SESSION_RESTORE_SCOPE);
      return this.selectSession(session, { updateUrl: false, navigation });
    }
    if (options?.reconnect !== false) {
      const wasOpen = this.sessionConnectionOpen;
      this.socket.reconnect();
      // The normal open callback owns catch-up after reconnect. Do not queue
      // another full read while the replacement connection is still opening.
      if (wasOpen) return Promise.resolve();
    }
    return this.refreshSelectedSession(undefined, { recoverNetwork: true });
  }

  private closeSessionSubscription(): void {
    this.selectedSessionSubscriptionSeq = undefined;
    this.subscription = {};
    this.sessionConnectionOpen = false;
    this.socket.close();
  }

  private updateSubscriptionState(state: SessionConnectionState): void {
    this.sessionConnectionOpen = state === "open";
    if (!this.sessionConnectionOpen && this.getState().conversationRefreshedAt !== undefined) this.setState({ conversationSync: "stale" });
  }

  /**
   * Refresh the selected session's transcript, status, and in-flight partial.
   * `options.silent` marks a best-effort background trigger (the poll timer):
   * a failure is logged instead of churning the global error state every tick.
   * Resume/reconnect reads get a short, silent network-recovery window. Other
   * errors and exhausted recovery remain visible; mutations are never retried.
   */
  refreshSelectedSession(sessionId = this.getState().selectedSession?.id, options?: { silent?: boolean; recoverNetwork?: boolean }): Promise<void> {
    const session = this.getState().selectedSession;
    if (sessionId === undefined || session?.id !== sessionId) return Promise.resolve();
    // Polls/resume must not bypass the shell's first-paint boundary.
    if (this.selectedSessionLoadDeferred) return Promise.resolve();
    if (session.archived === true || isClientPendingStartSessionInfo(session)) return Promise.resolve();
    const machineId = selectedMachineId(this.getState());
    const target: SelectedSessionRefreshTarget = {
      session,
      machineId,
      selectionSeq: this.selectionSeq,
      errorOwner: this.captureSessionErrorOwner(session),
      ...(options?.recoverNetwork === true ? { recoverNetwork: true } : {}),
    };
    const sync = this.getState().conversationSync;
    if (options?.silent !== true && sync !== "stale" && sync !== "interrupted") this.setState({ conversationSync: "catching-up" });
    return this.requestSelectedSessionRefresh(target).catch((error: unknown) => {
      if (options?.recoverNetwork === true && !this.isCurrentRefreshTarget(target)) return;
      if (options?.silent === true) {
        console.warn("Selected session background refresh failed", error);
        return;
      }
      if (error instanceof NetworkRequestError) {
        this.browserErrors.reportLocalized(
          sessionBrowserErrorScope(target.machineId, target.session.id, target.errorOwner),
          () => feedbackMessages.t("conversationRefresh"),
          "session-refresh",
        );
      } else {
        this.reportSessionError(target.session, target.machineId, error, target.errorOwner);
      }
    });
  }

  private bufferRefreshEvents(target: SelectedSessionRefreshTarget): SelectedSessionRefreshBuffer {
    if (this.refreshEventBuffer !== undefined && this.isCurrentRefreshTarget(this.refreshEventBuffer.target)) return this.refreshEventBuffer;
    this.flushPendingUpdates();
    const buffer: SelectedSessionRefreshBuffer = {
      target, source: this.subscription.source, events: [], pendingDialogs: this.getState().pendingDialogs,
      historyRevision: this.transcripts.historyRevision(machineSessionKey(target.machineId, target.session.id)),
    };
    this.refreshEventBuffer = buffer;
    return buffer;
  }

  private async refreshSessionNotifications(session: SessionInfo, machineId: string): Promise<void> {
    try {
      await this.notifications?.refreshSelectedSession(session, machineId);
    } catch (error) {
      // The notification controller owns inbox failures. A rejecting bridge
      // must still be observed, without turning it into a transcript failure.
      console.warn("Selected session notification refresh failed", error);
    }
  }

  private async joinSelectedSessionSnapshot(target: SelectedSessionRefreshTarget): Promise<boolean> {
    let ready = false;
    let complete!: () => void;
    const snapshotReady = new Promise<boolean>((resolve) => {
      complete = () => { ready = true; resolve(true); };
    });
    const join = { selectionSeq: target.selectionSeq, complete };
    this.initialSnapshotReady = join;
    const drained = this.requestSelectedSessionRefresh(target).then(() => ready, (error: unknown) => {
      if (!ready) throw error;
      // Completion no longer owns later passes, but their failures still need
      // an observer even if no explicit refresh caller is awaiting them.
      this.reportSessionError(target.session, target.machineId, error, target.errorOwner);
      return true;
    });
    try {
      return await Promise.race([snapshotReady, drained]);
    } finally {
      if (this.initialSnapshotReady === join) this.initialSnapshotReady = undefined;
    }
  }

  private requestSelectedSessionRefresh(target: SelectedSessionRefreshTarget): Promise<void> {
    if (!this.isCurrentRefreshTarget(target)) return Promise.resolve();
    const key = machineSessionKey(target.machineId, target.session.id);
    // Protect the initial queued join, but do not let a coalesced caller pause
    // healthy socket output while another caller is waiting to retry HTTP.
    if (this.selectedSessionRecoveryTarget === undefined || !this.isCurrentRefreshTarget(this.selectedSessionRecoveryTarget)) {
      this.bufferRefreshEvents(target);
    }
    // Inbox work has its own completion and error owner, not transcript readiness.
    void Promise.resolve().then(() => {
      if (!this.isCurrentRefreshTarget(target)) return;
      return this.refreshSessionNotifications(target.session, target.machineId);
    });
    const transcriptRefresh = this.selectedSessionRefreshes.request(key, async () => {
      if (!this.isCurrentRefreshTarget(target)) return;
      const read = () => this.readSelectedSessionSnapshot(target, key);
      if (target.recoverNetwork !== true) {
        await read();
        return;
      }
      this.selectedSessionRecoveryTarget = target;
      try {
        await readWithNetworkRecovery(read, () => this.isCurrentRefreshTarget(target));
      } finally {
        if (this.selectedSessionRecoveryTarget === target) this.selectedSessionRecoveryTarget = undefined;
      }
    });
    return transcriptRefresh.catch((error: unknown) => {
      if (this.isCurrentRefreshTarget(target)) this.setState({ conversationSync: "interrupted" });
      throw error;
    });
  }

  private cancelSelectedSessionReads(): void {
    this.selectedSessionReadAbort.abort();
    this.selectedSessionReadAbort = new AbortController();
  }

  private async readSelectedSessionSnapshot(target: SelectedSessionRefreshTarget, key: string): Promise<void> {
    const buffer = this.bufferRefreshEvents(target);
    let subscription = this.subscription;
    const observeRuntime = this.observeSessionSnapshot?.(target.machineId, target.session.id);
    const signal = this.selectedSessionReadAbort.signal;
    let appliedHistoryRevision: number;
    let appliedStatus: SessionStatus;
    const recoveryError = this.browserErrors.captureRecovery(
      sessionBrowserErrorScope(target.machineId, target.session.id, target.errorOwner), "session-refresh",
    );
    try {
      const read = () => this.api.transcriptSnapshot(target.session, {
        limit: MESSAGE_PAGE_SIZE,
        signal,
        timeoutMs: 10_000,
      }, target.machineId);
      const current = () => this.isCurrentRefreshTarget(target) && this.transcripts.historyRevision(key) === buffer.historyRevision;
      const compatible = (source?: string) => this.subscription.source === undefined || this.subscription.source === source;
      let snapshot = await read();
      if (!current()) return;
      // HTTP and WebSocket proxy targets can diverge during a handoff. Keep
      // buffering across one fresh lookup; never certify a foreign snapshot.
      if (!compatible(snapshot.streamSource)) {
        subscription = this.subscription;
        snapshot = await read();
        if (!current()) return;
        if (!compatible(snapshot.streamSource)) throw new Error("Session snapshot and subscription reached different daemons");
      }
      if (buffer.source !== undefined && buffer.source !== snapshot.streamSource) buffer.events = [];
      this.browserErrors.clearRecovered(recoveryError);
      const { page } = snapshot;
      const applied = this.getState().sessionStatuses[target.session.id];
      const status = reconcileTranscriptStatus(snapshot.status, snapshot.seq, applied, buffer.events);
      // History can load before the proxy subscribes (or from a legacy peer).
      // Never expose HTTP extension text to plugins until the socket confirms
      // the same producer. Its join frame supplies the current display too.
      const acceptDisplay = subscription === this.subscription && subscription.source !== undefined
        && subscription.source === snapshot.streamSource
        && (subscription.displayWatermark === undefined || snapshot.seq >= subscription.displayWatermark);
      const extensionDisplay = acceptDisplay ? snapshot.extensionDisplay ?? [] : this.getState().extensionDisplay;
      this.preserveBufferedDialogOutcomes(buffer, snapshot.seq);
      if (!this.isUnchangedSelectedRefresh(target, key, page, status, snapshot)) {
        // History, partial, and watermark describe the same daemon boundary.
        // Replay only events newer than it; never overwrite an already-applied
        // live event with a response that was captured before that event.
        if (this.streamWatermark && this.streamWatermark.source !== snapshot.streamSource) this.transcripts.discard(key);
        const history = this.transcripts.mergeSnapshot(key, page);
        const messages = this.transcripts.seedStreamingPartial(history.messages, snapshot.partial);
        this.streamWatermark = { sessionId: target.session.id, seq: snapshot.seq, source: snapshot.streamSource };
        this.setState({ ...history, messages, extensionDisplay, status, activity: this.getState().sessionActivities[target.session.id] });
        this.applyStatus(status, "snapshot");
        this.lastAppliedSelectedRefresh = { selectionSeq: target.selectionSeq, partialJson: selectedRefreshPartialJson(snapshot) };
      } else if (JSON.stringify(extensionDisplay) !== JSON.stringify(this.getState().extensionDisplay)) {
        this.setState({ extensionDisplay });
      }
      const accepted = this.getState().sessionStatuses[target.session.id];
      if (accepted?.statusRevision) this.countWatermarks.set(accepted, snapshot.seq);
      if (acceptDisplay) subscription.displayWatermark = snapshot.seq;
      appliedHistoryRevision = this.transcripts.historyRevision(key);
      appliedStatus = status;
    } catch (error) {
      // Selection/disposal cancellation is not a failure of the retired session.
      if (signal.aborted && error === signal.reason && !this.isCurrentRefreshTarget(target)) return;
      throw error;
    } finally {
      if (this.refreshEventBuffer === buffer) this.refreshEventBuffer = undefined;
      // Release every attempt, including failed ones, before any retry delay.
      // Live output and dialogs must keep flowing while HTTP recovers.
      if (this.isCurrentRefreshTarget(target)) {
        for (const event of buffer.events) {
          if (!this.isCurrentRefreshTarget(target)) break;
          this.applyEvent(event);
        }
      }
    }
    // Replay may invalidate the just-read branch and enqueue its replacement.
    // Only a coherent snapshot surviving that replay can complete the join.
    if (this.transcripts.historyRevision(key) === appliedHistoryRevision && this.isCurrentRefreshTarget(target)) {
      this.setState({ conversationSync: this.sessionConnectionOpen ? "checked" : "stale", conversationRefreshedAt: Date.now() });
      // Observers include rendered-completion acknowledgement. A snapshot
      // invalidated by buffered branch changes must never certify unseen output.
      observeRuntime?.(appliedStatus);
      if (this.initialSnapshotReady?.selectionSeq === target.selectionSeq) this.initialSnapshotReady.complete();
    }
  }

  private preserveBufferedDialogOutcomes(buffer: SelectedSessionRefreshBuffer, seq: number): void {
    // Status snapshots contain open dialogs, not their transient outcome cards.
    // Retain closes that replay will drop, using the pre-refresh dialog payloads
    // even if a global status has already removed them from the open list.
    const dialogs = new Map(buffer.pendingDialogs.map((dialog) => [dialog.dialogId, dialog]));
    for (const event of buffer.events) {
      if (event.seq === undefined || event.seq > seq || this.isStreamEventBelowWatermark(event)) continue;
      if (event.type === "dialog.opened") dialogs.set(event.dialog.dialogId, event.dialog);
      if (event.type === "dialog.closed") {
        const dialog = dialogs.get(event.dialogId);
        if (dialog !== undefined) this.recordClosedDialog({ dialog, reason: event.reason, ...(event.answer === undefined ? {} : { answer: event.answer }) });
        dialogs.delete(event.dialogId);
      }
    }
  }

  /**
   * Skip the transcript merge (not display reconciliation) when the page
   * is exactly the cached history tail, the status
   * matches the applied status, and the in-flight partial is unchanged since
   * the last applied refresh of this selection. The stream watermark is
   * deliberately not advanced on a skip: the gate says nothing about frames
   * outside page/status/partial (e.g. activity), so those events must remain
   * applicable, never droppable as "already reflected".
   */
  private isUnchangedSelectedRefresh(target: SelectedSessionRefreshTarget, key: string, page: MessagePage, status: SessionStatus, streamSnapshot: SessionStreamSnapshot): boolean {
    const last = this.lastAppliedSelectedRefresh;
    if (last?.selectionSeq !== target.selectionSeq) return false;
    // A restarted daemon starts a new sequence even if its history is identical.
    if (streamSnapshot.streamSource !== this.streamWatermark?.source || streamSnapshot.seq < (this.streamWatermark?.seq ?? 0)) return false;
    if (selectedRefreshPartialJson(streamSnapshot) !== last.partialJson) return false;
    if (!isHistoryTailSlice(this.transcripts.rawHistoryPage(key), page)) return false;
    if (JSON.stringify(status) !== JSON.stringify(this.getState().status)) return false;
    // applyStatus has one effect even for identical input: it clears a stale
    // active activity. A tick that would clear is not redundant.
    return this.getState().sessionActivities[status.sessionId]?.phase !== "active" || isSessionActive(status);
  }

  private isCurrentRefreshTarget(target: SelectedSessionRefreshTarget): boolean {
    return this.isCurrentSessionSelection(target.session.id, target.machineId, target.selectionSeq)
      && navigationIsCurrent(target.navigation);
  }

  private isCurrentSessionSelection(sessionId: string, machineId: string, selectionSeq: number): boolean {
    return selectionSeq === this.selectionSeq && this.isSelectedSessionIdentity(sessionId, machineId);
  }

  private isCurrentRestoreOperation(machineId: string, selectionSeq: number, navigation?: NavigationFreshness): boolean {
    return selectionSeq === this.selectionSeq
      && selectedMachineId(this.getState()) === machineId
      && navigationIsCurrent(navigation);
  }

  private isSelectedSessionIdentity(sessionId: string, machineId: string): boolean {
    if (this.disposed) return false;
    const state = this.getState();
    const selected = state.selectedSession;
    return selectedMachineId(state) === machineId
      && selected?.id === sessionId
      && selected.archived !== true
      && !isClientPendingStartSessionInfo(selected);
  }

  private reportSessionError(session: SessionInfo, machineId: string, error: unknown, errorOwner: SessionBrowserErrorOwner = { cwd: session.cwd }): void {
    // The owner is captured before the operation awaits. Falling back to the
    // session's immutable cwd is safe; deriving workspace metadata here would
    // let a later selection misattribute the failure.
    const scope = sessionBrowserErrorScope(machineId, session.id, errorOwner);
    if (error instanceof HistoryActionError || error instanceof PendingSessionError || error instanceof SessionFeedbackError || error instanceof CommandResultError) this.browserErrors.reportLocalized(scope, () => String(error));
    else this.browserErrors.report(scope, String(error));
  }

  private captureSessionErrorOwner(session: SessionInfo, workspace = this.workspaceForSessionError(session)): SessionBrowserErrorOwner {
    return {
      cwd: session.cwd,
      ...(workspace === undefined ? {} : { projectId: workspace.projectId, workspaceId: workspace.id }),
    };
  }

  private workspaceForSessionError(session: SessionInfo): Workspace | undefined {
    const state = this.getState();
    const candidates = [
      state.selectedWorkspace,
      ...state.workspaces,
      ...Object.values(state.workspacesByProjectId).flat(),
    ];
    return candidates.find((workspace): workspace is Workspace => workspace?.path === session.cwd);
  }

  private reportWorkspaceError(workspace: Workspace, machineId: string, error: unknown): void {
    const scope = workspaceBrowserErrorScope(machineId, workspace.projectId, workspace.id);
    if (error instanceof SessionFeedbackError) this.browserErrors.reportLocalized(scope, () => String(error));
    else this.browserErrors.report(scope, String(error));
  }

  private applyBulkSessionFailures(action: "archive" | "delete", failures: readonly string[], machineId: string, workspace: Workspace | undefined, fallbackSession: SessionInfo | undefined, errorOwner: SessionBrowserErrorOwner): void {
    if (failures.length === 0) return;
    this.reportWorkspaceOrSessionError(
      workspace,
      fallbackSession,
      machineId,
      new SessionFeedbackError(() => feedbackMessages.t(action === "archive" ? "archivePartialFailure" : "deletePartialFailure", {
        count: failures.length,
        details: failures.join("; "),
      })),
      errorOwner,
    );
  }

  private reportWorkspaceOrSessionError(workspace: Workspace | undefined, session: SessionInfo | undefined, machineId: string, error: unknown, errorOwner?: SessionBrowserErrorOwner): void {
    if (workspace !== undefined) this.reportWorkspaceError(workspace, machineId, error);
    else if (session !== undefined) this.reportSessionError(session, machineId, error, errorOwner);
  }

  private sessionCacheKey(sessionId: string): string {
    return machineSessionKey(selectedMachineId(this.getState()), sessionId);
  }

  private statusForSession(session: SessionInfo | undefined): SessionStatus | undefined {
    if (session === undefined) return undefined;
    const state = this.getState();
    if (state.status?.sessionId === session.id && state.selectedSession?.id === session.id) return state.status;
    return state.sessionStatuses[session.id];
  }

  private workspaceSelectionKey(cwd: string): string {
    return `${selectedMachineId(this.getState())}:${cwd}`;
  }

  private replaceSession(session: SessionInfo) {
    const current = this.getState().selectedSession;
    this.setState({
      sessions: this.getState().sessions.map((candidate) => candidate.id === session.id ? session : candidate),
      selectedSession: current?.id === session.id ? session : current,
    });
  }

  private replaceSessionInList(session: SessionInfo): void {
    this.setState({ sessions: this.getState().sessions.map((candidate) => candidate.id === session.id ? session : candidate) });
  }

  private navigationSelection(): NavigationSelection {
    const captured = this.captureNavigation?.();
    if (captured !== undefined) return captured;
    const state = this.getState();
    const selectedSession = state.selectedSession;
    return {
      machineId: selectedMachineId(state),
      projectId: state.selectedProject?.id,
      workspaceId: state.selectedWorkspace?.id,
      sessionId: selectedSession?.id,
    };
  }

  private navigationSelectionMatchesState(expected: NavigationSelection): boolean {
    const current = this.navigationSelection();
    return current.machineId === expected.machineId
      && current.projectId === expected.projectId
      && current.workspaceId === expected.workspaceId
      && current.sessionId === expected.sessionId
      && current.tool === expected.tool
      && current.view === expected.view;
  }

  private createPendingSessionStart(workspace: Workspace, machineId: string, expectedNavigation: NavigationSelection, pendingUrlPublished: boolean): PendingSessionStart {
    // getRandomValues also works for LAN HTTP deployments (randomUUID requires HTTPS).
    const token = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("");
    const tempId = `creating:${token}`;
    const now = new Date().toISOString();
    const session: ClientPendingStartSessionInfo = {
      id: tempId,
      path: `pi-web://pending-session/${tempId}`,
      cwd: workspace.path,
      persisted: false,
      get name() { return pendingMessages.t("newSession"); },
      created: now,
      modified: now,
      messageCount: 0,
      firstMessage: "",
      clientPendingStart: true,
      machineId,
    };
    return { tempId, originWorkspace: workspace, workspaceId: workspace.id, cwd: workspace.path, machineId, expectedNavigation, pendingUrlPublished, session, queuedSends: [], discarded: false };
  }

  private insertAndSelectPendingSession(session: ClientPendingStartSessionInfo, options?: { updateUrl?: boolean | undefined }): void {
    const state = this.getState();
    this.selectClientPendingStartSession(session, {
      activity: creatingPendingSessionActivity(session.id),
      sessions: [session, ...state.sessions.filter((candidate) => candidate.id !== session.id)],
      updateUrl: options?.updateUrl,
    });
  }

  private selectClientPendingStartSession(session: ClientPendingStartSessionInfo, options?: { updateUrl?: boolean | undefined; activity?: SessionActivity | undefined; sessions?: SessionInfo[] | undefined }): void {
    this.cancelSelectedSessionReads();
    this.selectedSessionLoadDeferred = false;
    this.sessionSelection.rememberSession({ ...session, cwd: this.workspaceSelectionKey(session.cwd) });
    this.selectionSeq += 1;
    this.selectedSessionJoinNavigation = undefined;
    this.closeSessionSubscription();
    this.notifications?.clearSelectedSession();
    this.streamWatermark = undefined;
    this.clearPendingUpdates();
    const state = this.getState();
    const pendingStart = this.pendingSessionStarts.get(session.id);
    this.sessionConnectionOpen = false;
    const activity = options?.activity ?? state.sessionActivities[session.id] ?? (pendingStart !== undefined ? creatingPendingSessionActivity(session.id, pendingStart.queuedSends.length) : undefined);
    this.setState({
      sessions: options?.sessions ?? (state.sessions.some((candidate) => candidate.id === session.id) ? state.sessions : [session, ...state.sessions]),
      selectedSession: session,
      conversationSync: undefined,
      conversationRefreshedAt: undefined,
      extensionDisplay: [],
      messages: [],
      messagePageStart: 0,
      messagePageEnd: 0,
      messagePageTotal: 0,
      isLoadingEarlierMessages: false,
      status: undefined,
      activity,
      pendingDialogs: [],
      closedDialogs: [],
      availableThinkingLevels: [],
      treeDialog: undefined,
      ...(activity === undefined ? {} : { sessionActivities: { ...state.sessionActivities, [session.id]: activity } }),
      error: "",
    });
    // Re-selecting the row mid-startup re-establishes the constructing
    // session's subscription; the close above dropped it with the old selection.
    if (pendingStart?.backendSessionId !== undefined) this.connectPendingStartSocket(pendingStart);
    if (options?.updateUrl !== false) this.updateUrl();
  }

  private async resolvePendingSessionStart(tempId: string, session: SessionInfo): Promise<void> {
    const pending = this.pendingSessionStarts.get(tempId);
    if (pending === undefined) return;
    this.pendingSessionStarts.delete(tempId);
    const queuedSends = pending.queuedSends.splice(0);
    const releasedCreatedSessions = this.takeSuppressedCreatedSessionsFor(pending.cwd, pending.machineId, session.id);
    if (pending.discarded) {
      clearDraft(machineSessionKey(pending.machineId, tempId));
      clearStagedAttachments(machineSessionKey(pending.machineId, tempId));
      this.setState({ clientQueuedSessionMessages: omitKey(this.getState().clientQueuedSessionMessages, tempId) });
      this.applyReleasedCreatedSessions(releasedCreatedSessions, pending.machineId);
      void this.api.stop(session, pending.machineId).catch(() => {
        // Best-effort cleanup for a backend session whose temporary UI row was discarded before creation finished.
      });
      return;
    }

    rememberCachedNewSession(session, pending.machineId);
    moveDraft(machineSessionKey(pending.machineId, tempId), machineSessionKey(pending.machineId, session.id));
    moveStagedAttachments(machineSessionKey(pending.machineId, tempId), machineSessionKey(pending.machineId, session.id));
    const cachedSession = markCachedNewSessionInfo(session, pending.machineId);
    const errorOwner = this.captureSessionErrorOwner(session, pending.originWorkspace);
    if (!this.isCurrentPendingStart(pending)) {
      this.setState({ clientQueuedSessionMessages: omitKey(this.getState().clientQueuedSessionMessages, tempId) });
      await this.flushQueuedPendingSends(cachedSession, pending.machineId, queuedSends, errorOwner);
      return;
    }

    const state = this.getState();
    const wasSelected = state.selectedSession?.id === tempId;
    const useNavigation = wasSelected && this.navigateToSession !== undefined;
    this.setState({
      sessions: replacePendingSessionInList(state.sessions, tempId, cachedSession),
      sessionActivities: omitSessionActivity(state.sessionActivities, tempId),
      sendingPrompts: moveRecordKey(state.sendingPrompts, tempId, cachedSession.id),
      clientQueuedSessionMessages: moveRecordKey(state.clientQueuedSessionMessages, tempId, cachedSession.id),
      ...(!useNavigation && wasSelected ? { selectedSession: cachedSession, status: state.sessionStatuses[cachedSession.id], activity: state.sessionActivities[cachedSession.id], pendingDialogs: state.sessionStatuses[cachedSession.id]?.pendingDialogs ?? [], closedDialogs: [] } : {}),
      error: "",
    });
    this.applyReleasedCreatedSessions(releasedCreatedSessions, pending.machineId);
    if (wasSelected) await this.reconcileCompletedPendingSelection(pending, cachedSession);
    await this.flushQueuedPendingSends(cachedSession, pending.machineId, queuedSends, errorOwner);
  }

  /**
   * Complete the UI half of a create only while its selection route is still
   * current. The backend result, list replacement, cache moves, and queued
   * sends have already been settled above and must not depend on this guard.
   * A stale completion must not leave the removed temporary row selected.
   */
  private async reconcileCompletedPendingSelection(pending: PendingSessionStart, session: SessionInfo): Promise<void> {
    const navigation = pending.navigation;
    if (!pending.pendingUrlPublished && !navigationIsCurrent(navigation)) {
      this.clearUnreconciledPendingSelection(pending, session);
      return;
    }

    pending.expectedNavigation = this.pendingStartExpectedNavigation(pending);
    if (this.navigateToSession !== undefined) {
      try {
        const accepted = await this.navigateToSession(session, {
          ...(pending.pendingUrlPublished ? { replace: true, creationHandoff: true } : {}),
          expected: pending.expectedNavigation,
        });
        // A successful navigator intentionally changes the session URL, so its
        // selection-scope token becomes stale as a consequence of the write it
        // just authorized. Trust the navigator's guarded boolean and only
        // recover if it left this pending row selected.
        if (accepted && this.getState().selectedSession?.id !== pending.tempId) return;
        this.clearUnreconciledPendingSelection(
          pending,
          session,
          accepted || pending.pendingUrlPublished || !navigationIsCurrent(navigation)
            ? undefined
            : () => pendingMessages.t("navigationChanged"),
        );
      } catch (error) {
        const detail = errorMessage(error);
        this.clearUnreconciledPendingSelection(pending, session, () => pendingMessages.t("selectionFailure", { detail }));
      }
      return;
    }

    try {
      await this.selectSession(session, { updateUrl: false, navigation });
      if (!navigationIsCurrent(navigation)) {
        this.clearUnreconciledPendingSelection(pending, session);
        return;
      }
      if (this.getState().selectedSession?.id !== session.id) {
        this.clearUnreconciledPendingSelection(pending, session, () => pendingMessages.t("selectionChanged"));
        return;
      }
      if (pending.pendingUrlPublished) this.updateUrl({ replace: true });
      else this.updateUrl();
    } catch (error) {
      const detail = errorMessage(error);
      this.clearUnreconciledPendingSelection(pending, session, () => pendingMessages.t("selectionFailure", { detail }));
    }
  }

  private pendingStartExpectedNavigation(pending: PendingSessionStart): NavigationSelection {
    const current = this.navigationSelection();
    if (pending.pendingUrlPublished) return {
      machineId: pending.machineId,
      projectId: pending.originWorkspace.projectId,
      workspaceId: pending.workspaceId,
      sessionId: pending.tempId,
    };
    // An updateUrl:false start leaves an already selected session in the
    // address bar while its temporary row is rendered. Retain the route
    // session id captured before the start and refresh only the live surface.
    return { ...current, sessionId: pending.expectedNavigation.sessionId };
  }

  private clearUnreconciledPendingSelection(pending: PendingSessionStart, session: SessionInfo, message?: () => string): void {
    const selectedId = this.getState().selectedSession?.id;
    if (selectedId !== pending.tempId && selectedId !== session.id) return;
    this.clearActiveSession();
    if (message !== undefined) {
      this.browserErrors.reportLocalized(
        workspaceBrowserErrorScope(pending.machineId, pending.originWorkspace.projectId, pending.workspaceId),
        message,
      );
    }
  }

  private failPendingSessionStart(tempId: string, error: unknown): void {
    const pending = this.pendingSessionStarts.get(tempId);
    if (pending === undefined) return;
    this.pendingSessionStarts.delete(tempId);
    const wasDiscarded = pending.discarded;
    // The pending start is dead: stop routing its dialog frames (a card on the
    // failed row could never be answered) and drop the early-subscribed socket
    // so it stops reconnecting against a session that may not exist.
    pending.discarded = true;
    if (this.getState().selectedSession?.id === tempId) this.closeSessionSubscription();
    const releasedCreatedSessions = this.takeSuppressedCreatedSessionsFor(pending.cwd, pending.machineId);
    const isCurrentPendingStart = this.isCurrentPendingStart(pending);
    if (wasDiscarded) {
      if (isCurrentPendingStart) this.applyReleasedCreatedSessions(releasedCreatedSessions, pending.machineId);
      return;
    }
    const message = errorMessage(error);
    const failureMessage = new PendingSessionError(() => pendingMessages.t("startFailure", { detail: message }));
    if (!isCurrentPendingStart) {
      // The temporary row belongs to the workspace that started it, even after
      // navigation reset the workspace-scoped session list. Report the late
      // failure at that retained workspace scope so it is visible on return
      // without attributing it to the newer selection.
      this.browserErrors.reportLocalized(workspaceBrowserErrorScope(pending.machineId, pending.originWorkspace.projectId, pending.originWorkspace.id), () => failureMessage.message);
      return;
    }
    const state = this.getState();
    const activity = failedPendingSessionActivity(tempId, message, pending.queuedSends.length);
    const hasPendingRow = state.sessions.some((session) => session.id === tempId);
    this.setState({
      sessions: hasPendingRow ? state.sessions : [pending.session, ...state.sessions],
      sessionActivities: { ...state.sessionActivities, [tempId]: activity },
      activity: state.selectedSession?.id === tempId ? activity : state.activity,
      // Open cards on the failed row are dead: the create is gone, so no
      // answer could ever reach the daemon. Settled outcomes stay as history.
      ...(state.selectedSession?.id === tempId ? { pendingDialogs: [] } : {}),
    });
    this.reportSessionError(pending.session, pending.machineId, failureMessage, this.captureSessionErrorOwner(pending.session, pending.originWorkspace));
    this.applyReleasedCreatedSessions(releasedCreatedSessions, pending.machineId);
  }

  private isCurrentPendingStart(pending: PendingSessionStart): boolean {
    const state = this.getState();
    return selectedMachineId(state) === pending.machineId
      && state.selectedWorkspace?.id === pending.workspaceId
      && state.selectedWorkspace.projectId === pending.originWorkspace.projectId;
  }

  private hasPendingStartFor(cwd: string, machineId: string): boolean {
    return Array.from(this.pendingSessionStarts.values()).some((pending) => pending.cwd === cwd && pending.machineId === machineId);
  }

  private isSuppressedCreatedSession(session: SessionInfo, machineId: string): boolean {
    const suppressed = this.suppressedCreatedSessions.get(session.id);
    return suppressed?.session.cwd === session.cwd && suppressed.machineId === machineId;
  }

  private takeSuppressedCreatedSessionsFor(cwd: string, machineId: string, resolvedSessionId?: string): SessionInfo[] {
    if (resolvedSessionId !== undefined) this.suppressedCreatedSessions.delete(resolvedSessionId);
    if (this.hasPendingStartFor(cwd, machineId)) return [];
    const released: SessionInfo[] = [];
    for (const [sessionId, suppressed] of this.suppressedCreatedSessions) {
      if (suppressed.session.cwd !== cwd || suppressed.machineId !== machineId) continue;
      this.suppressedCreatedSessions.delete(sessionId);
      released.push(suppressed.session);
    }
    return released;
  }

  private applyReleasedCreatedSessions(sessions: readonly SessionInfo[], machineId: string): void {
    if (sessions.length === 0 || selectedMachineId(this.getState()) !== machineId) return;
    const state = this.getState();
    if (state.selectedWorkspace === undefined) return;
    const existingIds = new Set(state.sessions.map((session) => session.id));
    const released = sessions.filter((session) => session.cwd === state.selectedWorkspace?.path && !existingIds.has(session.id));
    if (released.length === 0) return;
    this.setState({ sessions: [...released.reverse(), ...state.sessions] });
  }

  private mergePendingStartSessions(cwd: string, sessions: SessionInfo[], machineId: string): SessionInfo[] {
    const pending = this.getState().sessions.filter((session): session is ClientPendingStartSessionInfo => isClientPendingStartSessionInfo(session) && session.cwd === cwd && session.machineId === machineId);
    if (pending.length === 0) return sessions;
    const pendingIds = new Set(pending.map((session) => session.id));
    return [...pending, ...sessions.filter((session) => !pendingIds.has(session.id))];
  }

  private async recreateCachedNewSession(
    session: SessionInfo,
    options: SessionSelectionOptions | undefined,
    selectionSeq: number,
    errorOwner = this.captureSessionErrorOwner(session),
  ): Promise<void> {
    const machineId = selectedMachineId(this.getState());
    const expected = this.navigationSelection();
    try {
      const replacement = await this.api.startSession(session.cwd, machineId);
      if (!this.isCurrentSessionSelection(session.id, machineId, selectionSeq)) return;
      rememberCachedNewSession(replacement, machineId);
      moveDraft(this.sessionCacheKey(session.id), this.sessionCacheKey(replacement.id));
      moveStagedAttachments(this.sessionCacheKey(session.id), this.sessionCacheKey(replacement.id));
      forgetCachedNewSession(session.id, machineId);
      const cachedReplacement = markCachedNewSessionInfo(replacement, machineId);
      const wasSelected = this.getState().selectedSession?.id === session.id;
      // A session.created broadcast can insert the replacement before HTTP resolves.
      this.setState({
        sessions: [cachedReplacement, ...this.getState().sessions.filter((candidate) => candidate.id !== session.id && candidate.id !== replacement.id)],
        error: "",
      });
      if (wasSelected && this.navigateToSession !== undefined) {
        // Surface-only navigation retains this selection load. Carry its latest
        // surface, but keep the initiating hierarchy/session expectation so the
        // host still rejects a genuinely newer selection destination.
        const latest = this.navigationSelection();
        const accepted = await this.navigateToSession(cachedReplacement, {
          ...(options?.updateUrl === false ? { replace: true } : {}),
          expected: { ...expected, tool: latest.tool, view: latest.view },
        });
        // The replacement is durable, but rejected navigation does not grant
        // permission to select it or rewrite the newer URL. Retire only our
        // removed cached selection while the route owner finishes restoring.
        if (!accepted && this.isCurrentSessionSelection(session.id, machineId, selectionSeq)) {
          this.clearActiveSession();
        }
      } else {
        await this.selectSession(cachedReplacement, { updateUrl: false });
        this.updateUrl(options?.updateUrl === false ? { replace: true } : undefined);
      }
    } catch (error) {
      this.reportSessionError(session, machineId, error, errorOwner);
    }
  }

  private markCachedNewSessionPersisted(session: SessionInfo): void {
    if (!isCachedNewSessionInfo(session)) return;
    const latest = this.getState().sessions.find((candidate) => candidate.id === session.id) ?? session;
    this.replaceSession(stripCachedNewSessionMarker(latest));
  }

  private async applyCommandResult(result: CommandResult, expected: NavigationSelection): Promise<void> {
    if (result.type === "select") {
      this.setState({ commandDialog: { ...result, get title() { return result.presentation === undefined ? result.title : localizedCommandResult(result.presentation); } } });
      return;
    }
    if (result.type === "tree") {
      this.setState({ treeDialog: result.tree });
      return;
    }
    const message = result.message;
    if (message !== undefined && message !== "") this.setState({ messages: [...this.getState().messages, {
      role: result.type === "unsupported" ? "system" : "tool",
      parts: [{ type: "text", text: message, ...(result.presentation === undefined ? {} : { presentation: result.presentation }) }],
    }] });
    if (result.type !== "done" || result.session === undefined) return;

    if (result.promptDraft !== undefined) saveDraft(this.sessionCacheKey(result.session.id), result.promptDraft);
    const current = this.getState().selectedSession;
    const sessions = [result.session, ...this.getState().sessions.filter((session) => session.id !== result.session?.id)];
    this.setState({ sessions, ...(current?.id === result.session.id ? { selectedSession: result.session } : {}) });
    if (current?.id === result.session.id) return;
    if (!this.navigationSelectionMatchesState(expected)) return;
    if (this.navigateToSession !== undefined) {
      await this.navigateToSession(result.session, { expected });
      return;
    }
    await this.selectSession(result.session);
  }

  private applyCreatedSession(session: SessionInfo) {
    const state = this.getState();
    // Session trees are worktree-scoped, so a session created elsewhere has no
    // bearing on this listing.
    if (state.selectedWorkspace?.path !== session.cwd) return;
    if (state.sessions.some((candidate) => candidate.id === session.id)) return;
    const machineId = selectedMachineId(state);
    if (this.hasPendingStartFor(session.cwd, machineId)) {
      this.suppressedCreatedSessions.set(session.id, { session, machineId });
      return;
    }
    this.setState({ sessions: [session, ...state.sessions] });
  }

  private applyActivity(activity: SessionActivity) {
    this.setState({
      sessionActivities: { ...this.getState().sessionActivities, [activity.sessionId]: activity },
      activity: this.getState().selectedSession?.id === activity.sessionId ? activity : this.getState().activity,
    });
  }

  private applyStatus(status: SessionStatus, origin: "runtime" | "snapshot" = "runtime") {
    const state = this.getState();
    const previous = state.sessionStatuses[status.sessionId];
    if (olderStatus(status, previous)) return;
    const isSelected = state.selectedSession?.id === status.sessionId;
    // A duplicate publication must not undo an external disk append, but a
    // live message beyond that snapshot releases its count independently.
    const revision = status.statusRevision;
    if (origin === "runtime" && revision && previous?.statusRevision?.source === revision.source
      && previous.statusRevision.seq === revision.seq) {
      const watermark = this.countWatermarks.get(previous);
      if (watermark !== undefined) {
        status = withMessageCount(status, previous.messageCount);
        this.countWatermarks.set(status, watermark);
      }
    }
    const clearsStaleActivity = state.sessionActivities[status.sessionId]?.phase === "active" && !isSessionActive(status);
    this.setState({
      sessionStatuses: { ...state.sessionStatuses, [status.sessionId]: status },
      ...sessionMessageCountPatch(state, status.sessionId, status.messageCount),
      ...(clearsStaleActivity ? { sessionActivities: omitSessionActivity(state.sessionActivities, status.sessionId) } : {}),
      status: isSelected ? status : state.status,
      activity: isSelected && clearsStaleActivity ? undefined : state.activity,
      // Same for extension dialogs: the status projection is authoritative for
      // the open list. Closed-card outcomes are event/response-driven instead,
      // so a status without the dialog simply drops it from the open list.
      ...(isSelected ? { pendingDialogs: status.pendingDialogs ?? [] } : {}),
    });
  }

  private applyOpenedDialog(dialog: PendingExtensionDialog): void {
    const state = this.getState();
    if (state.selectedSession === undefined) return;
    // Events apply exactly once, so an id already on screen means this frame
    // was already reflected (e.g. a rehydrated open) and must not duplicate
    // the card.
    if (state.pendingDialogs.some((pending) => pending.dialogId === dialog.dialogId)) return;
    this.setState({ pendingDialogs: [...state.pendingDialogs, dialog] });
  }

  private applyClosedDialog(dialogId: string, reason: ExtensionDialogCloseReason, answer: ExtensionDialogAnswer | undefined): void {
    // A close for a dialog that is not on screen is already reflected here
    // (e.g. the answering browser's own response landed first), so it must not
    // clear or duplicate other cards.
    const dialog = this.getState().pendingDialogs.find((pending) => pending.dialogId === dialogId);
    if (dialog === undefined) return;
    this.recordClosedDialog({ dialog, reason, ...(answer === undefined ? {} : { answer }) });
  }

  private recordClosedDialog(closed: ClosedExtensionDialog): void {
    const state = this.getState();
    if (state.closedDialogs.some((entry) => entry.dialog.dialogId === closed.dialog.dialogId)) return;
    this.setState({
      pendingDialogs: state.pendingDialogs.filter((pending) => pending.dialogId !== closed.dialog.dialogId),
      closedDialogs: [...state.closedDialogs, closed],
    });
  }

  /** Drop a closed dialog's transient outcome card (e.g. the user dismissed it). */
  dismissClosedDialog(dialogId: string): void {
    const state = this.getState();
    if (!state.closedDialogs.some((entry) => entry.dialog.dialogId === dialogId)) return;
    this.setState({ closedDialogs: state.closedDialogs.filter((entry) => entry.dialog.dialogId !== dialogId) });
  }

  private applySessionName(sessionId: string, name: string | undefined) {
    const rename = (session: SessionInfo) => {
      if (session.id !== sessionId) return session;
      const next = { ...session };
      if (name === undefined || name === "") delete next.name;
      else next.name = name;
      return next;
    };
    const selectedSession = this.getState().selectedSession;
    this.setState({
      sessions: this.getState().sessions.map(rename),
      selectedSession: selectedSession === undefined ? undefined : rename(selectedSession),
    });
  }

  private applySessionMetadata(sessionId: string, metadata: NonNullable<SessionInfo["metadata"]>): void {
    const { sessions, selectedSession } = this.getState();
    const update = (session: SessionInfo): SessionInfo => session.id === sessionId ? { ...session, metadata } : session;
    const suppressed = this.suppressedCreatedSessions.get(sessionId);
    if (suppressed?.machineId === selectedMachineId(this.getState())) {
      this.suppressedCreatedSessions.set(sessionId, { ...suppressed, session: update(suppressed.session) });
    }
    if (selectedSession?.id !== sessionId && !sessions.some((session) => session.id === sessionId)) return;
    this.setState({ sessions: sessions.map(update), selectedSession: selectedSession === undefined ? undefined : update(selectedSession) });
  }

  private joinSessionStream(event: Extract<SessionUiEvent, { type: "session.join" }>): void {
    this.subscription.source = event.streamSource;
    const buffer = this.refreshEventBuffer;
    if (buffer) {
      // A previous socket may already have queued frames before the first
      // snapshot established a watermark. Never replay them on another daemon.
      if (buffer.source !== event.streamSource) buffer.events = [];
      buffer.source = event.streamSource;
    }
    const previous = this.streamWatermark;
    if (previous && previous.source !== event.streamSource) {
      // Retire the projection and any pagination reads, not just its sequence.
      const key = this.sessionCacheKey(previous.sessionId);
      this.transcripts.discard(key);
      this.streamWatermark = undefined;
      this.lastAppliedSelectedRefresh = undefined;
      delete this.subscription.displayWatermark;
      this.pendingTranscriptEvents = [];
      this.setState({
        messages: [], messagePageStart: 0, messagePageEnd: 0, messagePageTotal: 0,
        conversationRefreshedAt: undefined, pendingDialogs: [], extensionDisplay: [],
      });
      if (buffer) {
        buffer.historyRevision = this.transcripts.historyRevision(key);
        buffer.pendingDialogs = [];
      } else {
        void this.refreshSelectedSession(previous.sessionId, { recoverNetwork: true });
      }
    }
    const watermark = this.subscription.displayWatermark;
    if (watermark !== undefined && event.seq !== undefined && event.seq <= watermark) return;
    if (event.seq !== undefined) this.subscription.displayWatermark = event.seq;
    this.setState({ extensionDisplay: event.extensionDisplay ?? [] });
  }

  private applyEvent(event: SessionUiEvent) {
    // Notification revisions use their own join snapshot. Handle them before the
    // transcript watermark so a notification event sharing an already-seeded
    // transcript sequence cannot be lost.
    if (event.type === "notifications.inbox") {
      this.notifications?.applyInboxEvent(selectedMachineId(this.getState()), event);
      return;
    }
    // The daemon sends its identity before live frames, even when display is
    // disabled. Process it before buffering so an in-flight HTTP read sees it.
    if (event.type === "session.join") {
      this.joinSessionStream(event);
      return;
    }
    const buffer = this.refreshEventBuffer;
    if (buffer !== undefined && this.isCurrentRefreshTarget(buffer.target)) {
      buffer.events.push(event);
      return;
    }
    if (event.type === "extension.display") {
      if (event.seq !== undefined) {
        if (this.subscription.displayWatermark !== undefined && event.seq <= this.subscription.displayWatermark) return;
        this.subscription.displayWatermark = event.seq;
      }
      this.setState({ extensionDisplay: event.entries });
      return;
    }
    // Drop events already reflected in the seeded join snapshot (committed
    // history + partial). Everything past the watermark applies exactly once,
    // so live content streams directly on top of the seeded partial.
    if (this.isStreamEventBelowWatermark(event)) return;

    if (changesMessageCount(event)) {
      const status = this.getState().status;
      const watermark = status && this.countWatermarks.get(status);
      if (status && watermark !== undefined && (event.seq === undefined || event.seq > watermark)) this.countWatermarks.delete(status);
    }
    if (event.type === "session.tree.changed") {
      this.invalidateSessionTree();
      return;
    }

    // Status and activity arrive once per token (the server republishes them on
    // every transcript event). Buffer them alongside high-frequency transcript
    // deltas so the host component renders at most once per animation frame
    // instead of once per token. Coalescing these here is what keeps the prompt
    // editor's DOM stable during streaming, so in-progress touch gestures (e.g.
    // the iOS long-press edit/paste callout) are not interrupted by a re-render.
    if (event.type === "status.update") {
      this.queueStatusUpdate(event.status);
      return;
    }
    if (event.type === "activity.update") {
      this.queueActivityUpdate(event.activity);
      return;
    }
    if (isHighFrequencyTranscriptEvent(event)) {
      this.queueTranscriptEvent(event);
      return;
    }

    this.flushPendingUpdates();
    if (event.type === "dialog.opened") {
      this.applyOpenedDialog(event.dialog);
      return;
    }
    if (event.type === "dialog.closed") {
      this.applyClosedDialog(event.dialogId, event.reason, event.answer);
      return;
    }
    const transcript = this.transcripts.applyLiveEvent(this.getState().messages, event);
    if (transcript) {
      this.setState({ messages: transcript });
    } else if (event.type === "session.name") {
      this.applySessionName(event.sessionId, event.name);
    }
  }

  private queueTranscriptEvent(event: SessionUiEvent): void {
    this.pendingTranscriptEvents.push(event);
    this.schedulePendingFlush();
  }

  private queueStatusUpdate(status: SessionStatus): void {
    if (olderStatus(status, this.pendingStatusBySession.get(status.sessionId))
      || olderStatus(status, this.getState().sessionStatuses[status.sessionId])) return;
    this.pendingStatusBySession.set(status.sessionId, status);
    this.schedulePendingFlush();
  }

  private queueActivityUpdate(activity: SessionActivity): void {
    this.pendingActivityBySession.set(activity.sessionId, activity);
    this.schedulePendingFlush();
  }

  // Session startup progress arrives while the daemon is still constructing the
  // session, so the target row is resolved by exact identity only: a session id
  // the browser already knows (an open), else the correlation token this browser
  // minted for its own create and the daemon echoed back. Matching neither means
  // the row is not one this browser shows — an agent's or another tab's session is
  // *deliberately* absent while a create is pending — so it is ignored rather than
  // guessed at. A resolved row goes through the normal activity buffer, rendering
  // like any other activity and staying batched per frame.
  private queueStartupProgress(event: SessionStartupProgressEvent): void {
    if (this.getState().sessions.some((session) => session.id === event.activity.sessionId)) {
      this.queueActivityUpdate(event.activity);
      return;
    }
    const pending = event.startupToken === undefined ? undefined : this.pendingSessionStarts.get(event.startupToken);
    if (pending === undefined || pending.discarded) return;
    this.learnPendingStartBackendSession(pending, event.activity.sessionId);
    // An idle startup phase means the daemon has nothing left to attribute, so
    // restore this row's own generic wording rather than clearing the text of a
    // creation request that has not returned yet.
    this.queueActivityUpdate(event.activity.phase === "idle"
      ? creatingPendingSessionActivity(pending.tempId, pending.queuedSends.length)
      : pendingStartActivity(event.activity, pending.tempId));
  }

  private learnPendingStartBackendSession(pending: PendingSessionStart, sessionId: string): void {
    if (sessionId === "" || pending.backendSessionId !== undefined) return;
    pending.backendSessionId = sessionId;
    if (this.getState().selectedSession?.id === pending.tempId) this.connectPendingStartSocket(pending);
  }

  /**
   * Subscribe the selected pending-start row to its constructing session.
   * `session_start` dialogs park the create request until answered, so waiting
   * for readiness to subscribe would make them unanswerable; the per-session
   * event channel and (on this daemon version) the status route both serve a
   * session whose startup is still waiting on the user.
   */
  private connectPendingStartSocket(pending: PendingSessionStart): void {
    const backendSessionId = pending.backendSessionId;
    if (backendSessionId === undefined || pending.discarded) return;
    const ref: SessionRef = { id: backendSessionId, cwd: pending.cwd };
    this.socket.connect(
      ref,
      (event) => { this.applyPendingStartEvent(pending, event); },
      () => { this.resyncPendingStartDialogs(pending); },
      pending.machineId,
    );
    this.resyncPendingStartDialogs(pending);
  }

  /**
   * Recover dialogs that opened before this subscription connected (or during
   * a reconnect gap) from the daemon's status projection. The HTTP snapshot is
   * unordered against socket frames — dialogs the socket already opened or
   * closed are newer than anything it can say about them — so only genuinely
   * unknown opens are adopted, never a wholesale replace. A daemon that
   * predates mid-startup status answers 404 until readiness: tolerated, since
   * everything that opens from here still arrives as an event.
   */
  private resyncPendingStartDialogs(pending: PendingSessionStart): void {
    const backendSessionId = pending.backendSessionId;
    if (backendSessionId === undefined) return;
    void this.api.status({ id: backendSessionId, cwd: pending.cwd }, pending.machineId).then(
      (status) => {
        // Guard before applying: this unordered snapshot can land after the
        // readiness swap made the real session selected, and a stale replace
        // must not clobber the socket's fresher dialog state.
        if (pending.discarded || this.getState().selectedSession?.id !== pending.tempId) return;
        this.applyStatus(status);
        const state = this.getState();
        const knownIds = new Set<string>([
          ...state.pendingDialogs.map((pendingDialog) => pendingDialog.dialogId),
          ...state.closedDialogs.map((closed) => closed.dialog.dialogId),
        ]);
        const recovered = (status.pendingDialogs ?? []).filter((recoveredDialog) => !knownIds.has(recoveredDialog.dialogId));
        if (recovered.length > 0) this.setState({ pendingDialogs: [...state.pendingDialogs, ...recovered] });
      },
      () => undefined,
    );
  }

  /**
   * Route a constructing session's events onto its pending-start row. Only
   * dialog frames and their status reconciliation apply here: everything else
   * (transcript, activity, naming) is re-fetched authoritatively by the
   * readiness join, and routing it onto a temporary row would pollute state
   * keyed for a session that does not exist yet. Frames that arrive after the
   * row stopped being the selected pending start belong to the selection flow
   * that took over.
   */
  private applyPendingStartEvent(pending: PendingSessionStart, event: SessionUiEvent): void {
    if (pending.discarded || this.getState().selectedSession?.id !== pending.tempId) return;
    if (event.type === "dialog.opened") {
      this.applyOpenedDialog(event.dialog);
      return;
    }
    if (event.type === "dialog.closed") {
      this.applyClosedDialog(event.dialogId, event.reason, event.answer);
      return;
    }
    if (event.type === "status.update") this.applyPendingStartStatus(pending, event.status);
  }

  /**
   * Apply a constructing session's status from an ordered channel (the
   * socket's own status frame, or a dialog close response): the daemon's
   * projection is authoritative there, so the open list is replaced wholesale,
   * exactly as applyStatus does for a ready session. The per-session map stays
   * truthful too — the readiness swap seeds the selected status from it.
   */
  private applyPendingStartStatus(pending: PendingSessionStart, status: SessionStatus): void {
    this.applyStatus(status);
    if (pending.discarded || this.getState().selectedSession?.id !== pending.tempId) return;
    this.setState({ pendingDialogs: status.pendingDialogs ?? [] });
  }

  private schedulePendingFlush(): void {
    if (this.pendingFrame !== undefined) return;
    this.pendingFrame = requestAnimationFrame(() => {
      this.pendingFrame = undefined;
      this.flushPendingUpdates();
    });
  }

  // Apply buffered transcript deltas, activity, and status in one task. Activity
  // is applied before status to mirror the server's publish order, so an idle
  // status can clear the now-stale active activity it supersedes. Status and
  // activity are last-write-wins per session, so iterating the maps applies only
  // the latest buffered value per session. These writes run in a single task, so
  // Lit batches them into one render.
  flushPendingUpdates(): void {
    if (this.pendingTranscriptEvents.length > 0) {
      const events = this.pendingTranscriptEvents;
      this.pendingTranscriptEvents = [];
      let messages = this.getState().messages;
      for (const event of events) messages = this.transcripts.applyLiveEvent(messages, event) ?? messages;
      if (messages !== this.getState().messages) this.setState({ messages });
    }
    if (this.pendingActivityBySession.size > 0) {
      const activities = Array.from(this.pendingActivityBySession.values());
      this.pendingActivityBySession.clear();
      for (const activity of activities) this.applyActivity(activity);
    }
    if (this.pendingStatusBySession.size > 0) {
      const statuses = Array.from(this.pendingStatusBySession.values());
      this.pendingStatusBySession.clear();
      for (const status of statuses) this.applyStatus(status);
    }
  }

  private clearPendingUpdates(): void {
    this.refreshEventBuffer = undefined;
    this.pendingTranscriptEvents = [];
    this.pendingStatusBySession.clear();
    this.pendingActivityBySession.clear();
    if (this.pendingFrame === undefined) return;
    cancelAnimationFrame(this.pendingFrame);
    this.pendingFrame = undefined;
  }

  // Watermark filter for join-time exactly-once application. An event is below
  // the watermark when it belongs to the selected session's seeded snapshot
  // (`seq <= watermark.seq`); such events are already reflected in the committed
  // history + seeded partial and must be dropped. Events with no `seq` (which
  // should not occur on the per-session socket) are never dropped.
  private isStreamEventBelowWatermark(event: SessionUiEvent): boolean {
    // These effects are not part of the history/status/partial snapshot.
    // Tree invalidations also retire a separately loaded tree picker.
    if (event.type === "session.name" || event.type === "session.error" || event.type === "command.output"
      || event.type === "session.tree.changed") return false;
    const watermark = this.streamWatermark;
    if (watermark === undefined || watermark.sessionId !== this.getState().selectedSession?.id) return false;
    return event.seq !== undefined && event.seq <= watermark.seq;
  }
}

function changesMessageCount(event: SessionUiEvent): boolean {
  if (event.type !== "message.append" && event.type !== "message.end") return false;
  // Hidden custom completions have no payload. Visible extension cards and
  // generated summaries are also not persisted message entries.
  const message = event.message;
  if (message === null || typeof message !== "object" || !("role" in message) || message.role === "custom") return false;
  return !("source" in message && (message.source === "compaction" || message.source === "branch_summary"));
}

function reconcileTranscriptStatus(snapshot: SessionStatus, seq: number, applied: SessionStatus | undefined, buffered: SessionUiEvent[]): SessionStatus {
  if (!applied?.statusRevision || !olderStatus(snapshot, applied)) return snapshot;
  // A newer settings or warning revision can still carry the idle runtime's
  // stale disk count. Trust its count only if a message changed after capture
  // and the status was published after that change on the same stream.
  const published = applied.statusRevision.seq;
  const includesNewMessage = buffered.some((event) => event.seq !== undefined && event.seq > seq && event.seq <= published
    && changesMessageCount(event));
  return includesNewMessage ? applied : withMessageCount(applied, snapshot.messageCount);
}

function withMessageCount(status: SessionStatus, messageCount: number | undefined): SessionStatus {
  return messageCount === undefined || messageCount === status.messageCount ? status : { ...status, messageCount };
}

function olderStatus(candidate: SessionStatus, current: SessionStatus | undefined): boolean {
  const next = candidate.statusRevision;
  const previous = current?.statusRevision;
  return next !== undefined && previous !== undefined && next.source === previous.source && next.seq < previous.seq;
}

function selectedRefreshPartialJson(snapshot: SessionStreamSnapshot): string {
  return JSON.stringify(snapshot.partial ?? null);
}

function omitSessionActivity(activities: Record<string, SessionActivity>, sessionId: string): Record<string, SessionActivity> {
  return omitKey(activities, sessionId);
}

function omitKey<T>(record: Record<string, T>, key: string): Record<string, T> {
  return Object.fromEntries(Object.entries(record).filter(([id]) => id !== key));
}

function omitKeys<T>(record: Record<string, T>, keys: readonly string[]): Record<string, T> {
  if (keys.length === 0) return record;
  const removed = new Set(keys);
  return Object.fromEntries(Object.entries(record).filter(([id]) => !removed.has(id)));
}

function moveRecordKey<T>(record: Record<string, T>, fromKey: string, toKey: string): Record<string, T> {
  if (fromKey === toKey || !(fromKey in record)) return record;
  const value = record[fromKey];
  if (value === undefined) return record;
  return { ...omitKey(record, fromKey), [toKey]: value };
}

function replacePendingSessionInList(sessions: readonly SessionInfo[], pendingSessionId: string, resolvedSession: SessionInfo): SessionInfo[] {
  const next: SessionInfo[] = [];
  let inserted = false;
  for (const session of sessions) {
    if (session.id === pendingSessionId) {
      if (!inserted) {
        next.push(resolvedSession);
        inserted = true;
      }
      continue;
    }
    if (session.id === resolvedSession.id) continue;
    next.push(session);
  }
  if (!inserted) return [resolvedSession, ...next];
  return next;
}

function navigationIsCurrent(navigation: NavigationFreshness | undefined): boolean {
  return navigation === undefined || navigation.isCurrent();
}

function isClientPendingStartSessionInfo(session: SessionInfo | undefined): session is ClientPendingStartSessionInfo {
  return session !== undefined && "clientPendingStart" in session && session.clientPendingStart === true;
}

/**
 * Re-label a startup report onto the browser's own pending create row.
 *
 * The daemon's startup marker is dropped: this row stands for a create the user
 * asked for and is waiting on, which the browser has always reported as active
 * work in progress, rather than for a session the daemon is opening. Only the
 * phase text is borrowed, so the row keeps its own `creating · ` appearance.
 */
function pendingStartActivity(activity: SessionActivity, sessionId: string): SessionActivity {
  return {
    sessionId,
    phase: activity.phase,
    label: activity.label,
    ...(activity.detail === undefined ? {} : { detail: activity.detail }),
    ...(activity.startupPresentation === undefined ? {} : { startupPresentation: activity.startupPresentation }),
    ...(activity.runtimePresentation === undefined ? {} : { runtimePresentation: activity.runtimePresentation }),
    at: activity.at,
  };
}

function creatingPendingSessionActivity(sessionId: string, queuedCount = 0): SessionActivity {
  return {
    sessionId,
    phase: "active",
    get label() { return pendingMessages.t("creating"); },
    get detail() { return queuedCount > 0 ? pendingMessages.t("queued", { count: queuedCount }) : pendingMessages.t("waiting"); },
    at: new Date().toISOString(),
  };
}

function failedPendingSessionActivity(sessionId: string, message: string, queuedCount = 0): SessionActivity {
  return {
    sessionId,
    phase: "error",
    get label() { return pendingMessages.t("failed"); },
    get detail() { return pendingMessages.t("failedDetail", { detail: message, count: queuedCount }); },
    at: new Date().toISOString(),
  };
}

function promptAttachmentToPending(attachment: PromptAttachment, id: string): PendingAttachment {
  const size = Math.floor((attachment.data.replace(/=+$/, "").length * 3) / 4);
  if (attachment.kind === "image") {
    return { id, kind: "image", mimeType: attachment.mimeType, data: attachment.data, name: attachment.name ?? "image", size };
  }
  return { id, kind: "file", mimeType: attachment.mimeType, data: attachment.data, name: attachment.name ?? "file", size };
}

function queuedSessionMessagePreview(queued: QueuedPendingSessionSend): QueuedSessionMessage {
  if (queued.type === "prompt") {
    const attachmentCount = queued.attachments?.length ?? 0;
    return {
      kind: queued.streamingBehavior === "steer" ? "steer" : "followUp",
      get text() { return queuedPromptPreviewText(queued.text, queued.attachments); },
      ...(attachmentCount > 0 ? { hasAttachments: true, attachmentCount } : {}),
    };
  }
  return { kind: "followUp", text: queued.text };
}

function queuedPromptPreviewText(text: string, attachments: PromptAttachment[] | undefined): string {
  const attachmentText = queuedAttachmentSummary(attachments);
  if (attachmentText === undefined) return text;
  const trimmed = text.trim();
  return trimmed === "" ? attachmentText : pendingMessages.t("promptAttachments", { text, attachments: attachmentText });
}

function queuedAttachmentSummary(attachments: PromptAttachment[] | undefined): string | undefined {
  if (attachments === undefined || attachments.length === 0) return undefined;
  const names = attachments.map((attachment) => attachment.name?.trim()).filter((name): name is string => name !== undefined && name !== "");
  const count = attachments.length;
  if (names.length === 0) return pendingMessages.t("attachments", { count });
  return pendingMessages.t("namedAttachments", { count, names: names.slice(0, 3).join(", "), remaining: Math.max(0, names.length - 3) });
}

function uniqueSessionsById(sessions: readonly SessionInfo[]): SessionInfo[] {
  const seen = new Set<string>();
  const unique: SessionInfo[] = [];
  for (const session of sessions) {
    if (seen.has(session.id)) continue;
    seen.add(session.id);
    unique.push(session);
  }
  return unique;
}

function bulkFailureMessages(failures: readonly SessionBulkFailure[]): string[] {
  return failures.map((failure) => `${failure.sessionId}: ${failure.error}`);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function sessionMessageCountPatch(state: AppState, sessionId: string, messageCount: number | undefined): Pick<Partial<AppState>, "sessions" | "selectedSession"> {
  if (messageCount === undefined) return {};

  const sessionsChanged = state.sessions.some((session) => session.id === sessionId && session.messageCount !== messageCount);
  const sessions = sessionsChanged
    ? state.sessions.map((session) => session.id === sessionId ? { ...session, messageCount } : session)
    : undefined;
  const selectedSession = state.selectedSession?.id === sessionId && state.selectedSession.messageCount !== messageCount
    ? { ...state.selectedSession, messageCount }
    : state.selectedSession;

  return {
    ...(sessions === undefined ? {} : { sessions }),
    ...(selectedSession !== state.selectedSession ? { selectedSession } : {}),
  };
}

function isHighFrequencyTranscriptEvent(event: SessionUiEvent): boolean {
  return event.type === "assistant.delta" || event.type === "assistant.thinking.delta" || event.type === "shell.chunk";
}

function isSessionNotFoundError(error: unknown): boolean {
  return error instanceof Error && error.message.toLowerCase().includes("session not found");
}


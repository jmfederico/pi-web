import type {
  AskUserSubmission,
  SessionQueueMessageMutation,
  ExtensionDialogAnswer,
  ExtensionDialogCloseResponse,
  SavedPromptAttachment,
  SessionBulkArchiveResponse,
  SessionBulkDeleteArchivedResponse,
  SessionBulkMutationRef,
  SessionNotificationCatalogSnapshot,
  SessionNotificationDismissAllRequest,
  SessionNotificationDismissRequest,
  SessionNotificationInboxSnapshot,
  SessionModelScopeMode,
  SessionModelCatalogResponse,
  SessionDefaults,
  SessionDefaultsUpdate,
  SessionUnreadAcknowledgeRequest,
  SessionUnreadCatalogSnapshot,
} from "../../shared/apiTypes.js";
import type {
  ClientArchiveSessionsResponse,
  ClientCommand,
  ClientCommandResult,
  ClientMessagePage,
  ClientSession,
  ClientSessionCleanupExecuteResponse,
  ClientSessionCleanupPreviewResponse,
  ClientSessionModel,
  ClientSessionRef,
  ClientSessionStatus,
  ClientSessionTreeForkRequest,
  ClientSessionTreeForkResult,
  ClientSessionTreeNavigateRequest,
  ClientSessionTreeNavigateResult,
  ClientThinkingLevel,
  SessionStreamSnapshot,
  SessionTranscriptSnapshot,
} from "../types.js";
import type { NormalizedSessionCleanupRequest } from "./sessionCleanup.js";
import type { SessionMedia } from "./sessionMediaIndex.js";

export type SessionRouteRef = ClientSessionRef;

/**
 * Route-facing session contract for PI WEB's HTTP/WebSocket API.
 *
 * Keep transport concerns separate from the bundled Pi SDK implementation so
 * routes remain testable. Pi-specific lifecycle hooks such as auth-change
 * handling and daemon shutdown stay on the concrete service.
 */
export interface SessionRouteService {
  list(cwd: string): Promise<ClientSession[]>;
  /**
   * Create a session. `startupToken` is an opaque label the caller supplies so
   * it can recognise this construction's startup progress reports; the service
   * echoes it and never interprets it.
   */
  start(cwd: string, options?: { startupToken?: string }): Promise<ClientSession>;
  messages(ref: SessionRouteRef, page?: { before?: number; limit?: number }): Promise<ClientMessagePage>;
  /** Resolve image bytes without modifying the Pi transcript or runtime. */
  media(ref: SessionRouteRef, mediaId: string): Promise<SessionMedia | undefined>;
  status(ref: SessionRouteRef): Promise<ClientSessionStatus>;
  streamSnapshot(ref: SessionRouteRef): Promise<SessionStreamSnapshot>;
  transcriptSnapshot(ref: SessionRouteRef, page?: { limit?: number }): Promise<SessionTranscriptSnapshot>;
  notificationCatalog(): SessionNotificationCatalogSnapshot | Promise<SessionNotificationCatalogSnapshot>;
  unreadCatalog(): Promise<SessionUnreadCatalogSnapshot>;
  markUnread(sessionId: string, cwd: string): Promise<SessionUnreadCatalogSnapshot>;
  acknowledgeUnread(sessionId: string, request: SessionUnreadAcknowledgeRequest): Promise<SessionUnreadCatalogSnapshot>;
  notificationInbox(ref: SessionRouteRef): SessionNotificationInboxSnapshot | Promise<SessionNotificationInboxSnapshot>;
  dismissNotification(ref: SessionRouteRef, request: Omit<SessionNotificationDismissRequest, "cwd">): SessionNotificationInboxSnapshot | Promise<SessionNotificationInboxSnapshot>;
  dismissAllNotifications(ref: SessionRouteRef, request: Omit<SessionNotificationDismissAllRequest, "cwd">): SessionNotificationInboxSnapshot | Promise<SessionNotificationInboxSnapshot>;
  clearQueue(ref: SessionRouteRef): Promise<ClientSessionStatus>;
  mutateQueueMessage(ref: SessionRouteRef, mutation: SessionQueueMessageMutation): Promise<ClientSessionStatus>;
  submitAsk(ref: SessionRouteRef, askId: string, submission: AskUserSubmission): Promise<ClientSessionStatus>;
  cancelAsk(ref: SessionRouteRef, askId: string): Promise<ClientSessionStatus>;
  answerDialog(ref: SessionRouteRef, dialogId: string, value: ExtensionDialogAnswer): Promise<ExtensionDialogCloseResponse>;
  cancelDialog(ref: SessionRouteRef, dialogId: string): Promise<ExtensionDialogCloseResponse>;
  dismissWarning(ref: SessionRouteRef, dismissId: string): Promise<ClientSessionStatus>;
  getSessionDefaults(ref: SessionRouteRef): Promise<SessionDefaults>;
  setSessionDefaults(ref: SessionRouteRef, defaults: SessionDefaultsUpdate): Promise<SessionDefaults>;
  availableModels(ref: SessionRouteRef): Promise<ClientSessionModel[]>;
  /** The session machine's full available-model catalog with per-model enabled state, enabled models first. */
  modelCatalog(ref: SessionRouteRef): Promise<SessionModelCatalogResponse>;
  setModel(ref: SessionRouteRef, provider: string, modelId: string): Promise<ClientSessionStatus>;
  /** Add/remove one model to/from pi's enabled-models scope; returns the updated full catalog. */
  setModelEnabled(ref: SessionRouteRef, provider: string, modelId: string, enabled: boolean): Promise<SessionModelCatalogResponse>;
  /** Atomically clear the selection, snapshot available models, or retain only the current model. */
  setModelScope(ref: SessionRouteRef, mode: SessionModelScopeMode): Promise<SessionModelCatalogResponse>;
  cycleModel(ref: SessionRouteRef, direction: "forward" | "backward"): Promise<ClientSessionStatus>;
  availableThinkingLevels(ref: SessionRouteRef): Promise<ClientThinkingLevel[]>;
  setThinkingLevel(ref: SessionRouteRef, level: string): Promise<ClientSessionStatus>;
  cycleThinkingLevel(ref: SessionRouteRef): Promise<ClientSessionStatus>;
  /** Normalize and store the session display name; returns the stored name. */
  setSessionName(ref: SessionRouteRef, name: unknown): Promise<{ name: string }>;
  commands(ref: SessionRouteRef): Promise<ClientCommand[]>;
  prompt(ref: SessionRouteRef, text: unknown, streamingBehavior?: unknown, attachments?: unknown): Promise<void>;
  saveAttachments(ref: SessionRouteRef, attachments: unknown, folder?: string): Promise<SavedPromptAttachment[]>;
  cleanupPreview(request: NormalizedSessionCleanupRequest): Promise<ClientSessionCleanupPreviewResponse>;
  cleanup(request: NormalizedSessionCleanupRequest): Promise<ClientSessionCleanupExecuteResponse>;
  archiveMany(refs: readonly SessionBulkMutationRef[]): Promise<SessionBulkArchiveResponse>;
  deleteArchivedMany(refs: readonly SessionBulkMutationRef[]): Promise<SessionBulkDeleteArchivedResponse>;
  shell(ref: SessionRouteRef, text: string): Promise<void>;
  runCommand(ref: SessionRouteRef, text: string): Promise<ClientCommandResult>;
  respondToCommand(ref: SessionRouteRef, requestId: string, value: string): Promise<ClientCommandResult>;
  navigateTree(ref: SessionRouteRef, request: ClientSessionTreeNavigateRequest): Promise<ClientSessionTreeNavigateResult>;
  forkFromTree(ref: SessionRouteRef, request: ClientSessionTreeForkRequest): Promise<ClientSessionTreeForkResult>;
  abort(ref: SessionRouteRef): Promise<void>;
  stop(ref: SessionRouteRef): void | Promise<void>;
  archive(ref: SessionRouteRef): Promise<void>;
  archiveTree(ref: SessionRouteRef): Promise<ClientArchiveSessionsResponse>;
  restore(ref: SessionRouteRef): Promise<void>;
  reload(ref: SessionRouteRef): Promise<void>;
  detachParent(ref: SessionRouteRef): Promise<void>;
}

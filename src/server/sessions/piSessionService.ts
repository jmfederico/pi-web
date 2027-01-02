import { AsyncLocalStorage } from "node:async_hooks";
import { sessionNotificationSources, type SessionNotificationPresentation } from "../../shared/sessionNotificationPresentation.js";
import { randomUUID } from "node:crypto";
import { closeSync, openSync, readSync, statSync, type BigIntStats } from "node:fs";
import { join } from "node:path";
import { readFile, writeFile } from "node:fs/promises";
import type { ImageContent } from "@earendil-works/pi-ai";
import type { AgentMessage, StreamFn } from "@earendil-works/pi-agent-core";
import type { McpAuthServerOption, McpAuthServersResponse, OAuthFlowState, SessionActivity, SessionQueueMessageMutation } from "../../shared/apiTypes.js";
import { runtimeActivityFallbackLabel, type RuntimeActivityPresentation } from "../../shared/sessionActivityPresentation.js";
import { normalizeSessionDisplayName } from "../../shared/sessionDisplayName.js";
import { QueueCompatibilityGuard, mirroredQueueEntries, mutableQueueAgent, mutableTextMirror, parseQueueMessageMutation, queuedMessageAttachmentCounts, queuedMessageAttachmentCount, snapshotAgentQueues, type QueueAgent } from "./queuedMessageMutation.js";
import {
  createAgentSessionFromServices,
  createAgentSessionRuntime,
  createAgentSessionServices,
  createEventBus,
  createEditToolDefinition,
  defineTool,
  hasTrustRequiringProjectResources,
  ProjectTrustStore,
  readStoredCredential,
  SessionManager,
  SettingsManager,
  type AgentSessionRuntimeDiagnostic,
  type AgentSessionServices,
  type CreateAgentSessionRuntimeFactory,
  type CreateAgentSessionServicesOptions,
  type CustomMessageEntryDraft,
  type EditToolDetails,
  type ExtensionCommandContextActions,
  type ExtensionUIDialogOptions,
  type ExtensionUIContext,
  type MarkdownTransformer,
  type ModelRuntime,
  type ProjectTrustContext,
  type ProjectTrustEvent,
  type ProjectTrustEventResult,
  type ResourceDiagnostic,
  type RegisteredCommand,
} from "../../piSdk.js";
import type { ClientArchiveSessionsResponse, ClientCommand, ClientCommandResult, ClientMessagePage, ClientSession, ClientSessionCleanupExecuteResponse, ClientSessionCleanupPreviewResponse, ClientSessionModel, ClientSessionModelCatalogEntry, ClientSessionStatus, ClientSessionTreeForkRequest, ClientSessionTreeForkResult, ClientSessionTreeNavigateRequest, ClientSessionTreeNavigateResult, ClientThinkingLevel, SessionStreamSnapshot, SessionTranscriptSnapshot, SessionUiEvent } from "../types.js";
import { projectBrowserMessage } from "../browserMessageProjection.js";
import { isSessionMediaId } from "../../shared/sessionMedia.js";
import { getBuiltinExtensionFactories } from "./builtinExtensionFactories.js";
import { McpAuthFlowService } from "./mcpAuthFlowService.js";
import {
  SESSION_STATE_CUSTOM_TYPE, SESSION_STATE_RESET_CUSTOM_TYPE, createSessionStateData, latestSessionStateEntries, readSessionState,
  validateSessionStateNamespace, type SessionStateData, type SessionStateSnapshot, type SessionStateWrite,
} from "../../shared/sessionState.js";
import type { SessionMedia } from "./sessionMediaIndex.js";
import { pageMessages } from "./messagePaging.js";
import { clientSessionFirstMessagePreview } from "./clientSessionPreview.js";
import type { SessionEventHub } from "../realtime/sessionEventHub.js";
import { BUILTIN_COMMANDS } from "./builtinCommands.js";
import { SessionCommandService } from "./sessionCommandService.js";
import { SessionActivityMarker } from "./sessionActivityMarker.js";
import { SessionStatistics } from "./sessionStatistics.js";
import { projectSessionTree, type ProjectableSessionTreeNode } from "./sessionTreeProjection.js";
import { messageHistoryTargetId } from "./messageHistoryTarget.js";
import { SessionArchiveStore, type ArchivedSessionRecord, type ArchiveSessionInput } from "./sessionArchiveStore.js";
import { findArchiveCandidateByExactId, planSessionArchiveTree, type SessionArchiveTreeCandidate } from "./sessionArchiveTree.js";
import type { ActiveSession } from "./sessionRuntimeStore.js";
import type { PluginSessionSnapshot } from "../../shared/pluginCatalogTypes.js";
import { normalizeSessionPath, sessionRelationships } from "../../shared/sessionRelationships.js";
import type { PiWebHostPiSessionConnection } from "../../server-plugin-api.js";
import { PiSessionEventConnections } from "./piSessionEventConnections.js";
import { requireInitialSessionName } from "./sessionNameGenerator.js";
import { createExtensionSessionDispatch, parseInitialExtensionCommand } from "./extensionSessionDispatch.js";
import { computeEditPreview, type EditPreviewResult } from "./editPreview.js";
import { attachmentsToInlineImages, saveAttachmentsToWorkspace } from "./attachmentService.js";
import { loadEffectiveProjectAttachmentsConfig } from "../workspaces/projectPiWebConfig.js";
import type { PiWebConfigService } from "../configRoutes.js";
import { parsePromptAttachments } from "../../shared/promptAttachments.js";
import { ASK_USER_ANSWERS_CUSTOM_TYPE, SESSION_TREE_CUSTOM_INSTRUCTIONS_MAX_LENGTH, SESSION_UNREAD_LIMIT } from "../../shared/apiTypes.js";
import type {
  AskUserOutcome,
  AskUserSubmission,
  ExtensionDialogAnswer,
  ExtensionDialogCloseResponse,
  ExtensionDialogKind,
  ExtensionDialogOutcome,
  PiWebAttachmentsConfig,
  SavedPromptAttachment,
  SessionBulkArchiveResponse,
  SessionBulkDeleteArchivedResponse,
  SessionBulkFailure,
  SessionBulkMutationRef,
  SessionNotificationCatalogSnapshot,
  SessionNotificationClearReason,
  SessionNotificationDismissAllRequest,
  SessionNotificationDismissRequest,
  SessionNotificationInboxSnapshot,
  SessionModelScopeMode,
  SessionModelCatalogResponse,
  SessionUnreadAcknowledgeRequest,
  SessionUnreadCatalogSnapshot,
  SessionWarning,
} from "../../shared/apiTypes.js";
import type { SessionDefaults, SessionDefaultsUpdate } from "../../shared/apiTypes.js";
import { parseSessionDefaults, parseSessionDefaultsUpdate } from "../../shared/sessionDefaults.js";
import type { SessionRouteRef, SessionRouteService } from "./sessionService.js";

import { type AuthChange } from "./authService.js";
import { canonicalizeStoredCwd, cwdPathsEqual } from "../workingDirectory.js";
import { parsePersistedChildSubsessionLink, parsePersistedParentSubsessionLink, type PersistedChildSubsessionLink, type PersistedParentSubsessionLink } from "./subsessionProvenance.js";
import { readSessionHeaderSummary } from "./sessionFileHeader.js";
import type { WorkspaceActivityService } from "../activity/workspaceActivityService.js";
import { createAskUserToolDefinition } from "./askUserTool.js";
import { createRequestHumanInterventionToolDefinition } from "./requestHumanInterventionTool.js";
import { createArchiveSelfToolDefinition, type CheckSelfArchive } from "./archiveSelfTool.js";
import { continuesConversation, requestsHumanIntervention, SESSION_INTERVENTION_CUSTOM_TYPE, sessionInterventionRequired } from "./sessionIntervention.js";
import { createAskUserOutcome, renderAskUserAnswersText, resolveAskUserRequest } from "./askUserDomain.js";
import { PendingExtensionDialogStore, type ExtensionDialogCancelReason } from "./pendingExtensionDialogStore.js";
import { ExtensionDialogWaiters, effectiveExtensionDialogTimeoutMs, extensionDialogCancelValue } from "./extensionDialogWaiters.js";
import { DEFAULT_EXTENSION_DIALOGS_TIMEOUT_MS } from "../../config.js";
import { createSpawnSessionToolDefinition, type SpawnSessionInvocation, type SpawnSessionResult } from "./spawnSessionTool.js";
import type { SessionUiMetadata } from "../../shared/pluginApiTypes.js";
import { createExtensionSessionMetadata, readSessionUiMetadata, requireSessionUiMetadata, SESSION_UI_METADATA_CUSTOM_TYPE, sessionUiMetadataFromEntry } from "./sessionMetadata.js";
import { createSubsessionToolDefinitions, type SpawnSubsessionInvocation, type SpawnSubsessionResult, type SubsessionCheckResult, type SubsessionJoinResult, type SubsessionReadQuery, type SubsessionReadResult, type SubsessionStatus, type SubsessionSummary, type SubsessionToolDeps } from "./spawnSubsessionTool.js";
import { buildTranscriptView, type TranscriptView } from "./subsessionTranscript.js";
import { createSendSessionMessageToolDefinition, type SendSessionMessageInvocation, type SendSessionMessageResult, type SendSessionMessageToolDeps } from "./sendSessionMessageTool.js";
import { createSubsessionCompletionDelivery, type SubsessionCompletionDeliveryDeps } from "./subsessionCompletionDelivery.js";
import { completionReceiptIds, persistedSubsessionCompletions, renderSubsessionCompletions, SUBSESSION_COMPLETION_ENTRY_TYPE, SUBSESSION_NOTIFICATION_CUSTOM_TYPE, SUBSESSION_RECEIPT_ENTRY_TYPE, SubsessionCompletionInbox, type SubsessionCompletion } from "./subsessionCompletionInbox.js";
import { annotateAssistantThinkingLevel, historyMessagesFromEntries } from "./transcriptMessages.js";
import { planSessionCleanup, summarizeSessionCleanupExecution, type NormalizedSessionCleanupRequest, type SessionCleanupPlan } from "./sessionCleanup.js";
import type { SpawnTargetDecision, SpawnTargetResolver } from "./spawnTargetResolver.js";
import {
  SessionNotificationStore,
  type SessionNotificationGeneration,
  type SessionNotificationMutation,
} from "./sessionNotificationStore.js";
import { plainTextTheme } from "./plainTextTheme.js";
import { projectTranscriptMarkdown } from "./transcriptMarkdown.js";
import { SessionUnreadStore, type SessionUnreadMutation } from "./sessionUnreadStore.js";
import { SessionIdleTracker } from "./sessionIdleTracker.js";
import { applyEnabledModelToggle, catalogWithEnabledFirst, modelScopeId, persistedEnabledModelPatterns, resolveEnabledModelIds, resolveSessionModelOptions, scopedModelsFromEnabledIds, type EnabledModelCatalogEntry } from "./sessionModelScope.js";

/**
 * Minimal structured-logging seam, shaped like Fastify's logger so sessiond can
 * pass `app.log` directly. Defaults to a no-op so the service stays usable
 * without booting a server (e.g. in tests).
 */
export interface PiSessionLogger {
  info(details: Record<string, unknown>, message: string): void;
}

const noopLogger: PiSessionLogger = { info() { /* no-op */ } };
const DEFAULT_UNREAD_PUBLICATION_RETRY_MS = 1_000;
const SUBSESSION_DELIVERY_RETRY_DELAYS_MS = [2_000, 10_000, 30_000] as const;
/**
 * User-facing names for the two phases of session startup PI WEB can prove it
 * is inside: it awaits exactly one call for each, so the phase is a fact rather
 * than a guess. Deliberately free of internal symbol names and file paths.
 */
const STARTUP_PHASE_RUNTIME = "Starting the Pi session";
const STARTUP_PHASE_EXTENSIONS = "Loading session extensions";
/**
 * Appended to whichever phase is running when a background provider catalog
 * refresh happens to be in flight. It is stated as a concurrent fact, never as
 * the cause: PI WEB can verify that a refresh is running, but not that this
 * particular startup is waiting on it.
 */
const STARTUP_CONCURRENT_CATALOG_REFRESH = "provider model lists are refreshing";
const MAX_UNREAD_PUBLICATION_RETRY_MS = 30_000;
const MAX_PENDING_UNREAD_MUTATIONS = SESSION_UNREAD_LIMIT + 1;
/**
 * Upper bound on how often one idle runtime re-resolves its transcript file.
 * A runtime created in memory and never persisted has no session file, so
 * every poll would otherwise rescan the session directory; throttling keeps
 * steady-state polling of such a session O(1). The window can only delay
 * noticing a file the runtime did not write itself: once the runtime
 * persists, `getSessionFile()` answers and this throttle is bypassed.
 */
const IDLE_SESSION_FILE_RESOLUTION_THROTTLE_MS = 30_000;

function noop(): void {
  // Intentionally empty default unsubscribe callback.
}

function spawnTargetError(decision: Extract<SpawnTargetDecision, { allowed: false }>): Error {
  if (decision.reason === "not-registered") return new Error("Spawning session is not in a registered project");
  return new Error(`cwd must be a workspace of this project. Allowed: ${decision.allowedCwds.join(", ")}`);
}

/**
 * Tracked subsessions are worktree-scoped, so a requested target other than the
 * parent's own cwd fails closed instead of being silently retargeted. The
 * message names the rule and both supported ways to get work done elsewhere.
 */
function subsessionCwdError(spawningCwd: string, requestedCwd: string): Error {
  return new Error(`A tracked subsession runs in this session's working directory (${spawningCwd}); ${requestedCwd} was requested. Instruct the child to work elsewhere from this workspace, or use spawn_session for an independent session in another workspace.`);
}

function modelSpecOf(model: { provider: string; id: string }): string {
  return `${model.provider}/${model.id}`;
}

/**
 * Parse a strict `provider/model-id` spec: split on the first `/` (model ids
 * may themselves contain `/`) and require both parts to be non-empty.
 */
function parseModelSpec(spec: string): { provider: string; modelId: string } | undefined {
  const slash = spec.indexOf("/");
  if (slash <= 0 || slash === spec.length - 1) return undefined;
  return { provider: spec.slice(0, slash), modelId: spec.slice(slash + 1) };
}

/**
 * Error for a spawn-tool model spec that matched nothing. States the facts —
 * the bad spec and the required format — with deliberately no model list
 * (a list would invite guesses). The agent loop turns the throw into an
 * error tool result; how to recover is the agent's call.
 */
function unknownSpawnModelError(modelSpec: string): Error {
  return new Error(`Unknown model "${modelSpec}". Pass an exact "provider/model-id".`);
}

function authLossWarningKey(sessionId: string, provider: string, modelId: string): string {
  return `${sessionId}:${provider}/${modelId}`;
}

function refMatchesActiveSession(ref: PiSessionRef, active: ActiveSession<PiSessionRuntime>): boolean {
  return cwdPathsEqual(active.runtime.cwd, ref.cwd);
}

function refMatchesStartupSession(ref: PiSessionRef, session: PiAgentSession): boolean {
  return cwdPathsEqual(session.sessionManager.getCwd(), ref.cwd);
}

type QueuedPromptKind = "steer" | "followUp";

interface QueuedPrompt {
  kind: QueuedPromptKind;
  text: string;
  images?: ImageContent[];
  echoUserMessage?: boolean;
  /** Already-expanded SDK message moved behind held compaction prompts. */
  message?: AgentMessage;
}

interface TreeExclusiveOperationTarget {
  sessionId: string;
  session?: PiAgentSession;
  runtime?: PiSessionRuntime;
}

type PiTreeNavigationOptions = NonNullable<Parameters<ExtensionCommandContextActions["navigateTree"]>[1]>;
type PiForkOptions = Parameters<ExtensionCommandContextActions["fork"]>[1];

interface ExtensionCommandSubmission {
  session: PiAgentSession;
  active: boolean;
}

interface ExtensionCommandExecution {
  submission?: ExtensionCommandSubmission;
  sessionControl?: boolean;
}

function sessionTreeNavigationOptions(request: ClientSessionTreeNavigateRequest): PiTreeNavigationOptions {
  switch (request.summary.mode) {
    case "none":
      return { summarize: false };
    case "default":
      return { summarize: true };
    case "custom": {
      const customInstructions = request.summary.instructions.trim();
      if (customInstructions === "") throw new Error("Custom branch-summary instructions are required");
      if (customInstructions.length > SESSION_TREE_CUSTOM_INSTRUCTIONS_MAX_LENGTH) {
        throw new Error(`Custom branch-summary instructions must be at most ${String(SESSION_TREE_CUSTOM_INSTRUCTIONS_MAX_LENGTH)} characters`);
      }
      return { summarize: true, customInstructions };
    }
  }
}

function decrementWeakCount<Key extends object>(counts: WeakMap<Key, number>, key: Key): void {
  const remaining = (counts.get(key) ?? 1) - 1;
  if (remaining <= 0) counts.delete(key);
  else counts.set(key, remaining);
}

function decrementMapCount<Key>(counts: Map<Key, number>, key: Key): void {
  const remaining = (counts.get(key) ?? 1) - 1;
  if (remaining <= 0) counts.delete(key);
  else counts.set(key, remaining);
}

interface TrackedSubsessionLink {
  parentSessionId: string;
  childSessionId: string;
  childSessionFile?: string;
  parentSessionFile?: string;
  cwd?: string;
}

type SessionCreationProvenance = "tracked-subsession" | "host-one-shot";

interface StartSessionOptions {
  parentSession?: string;
  /** Public metadata is initialized on the manager before extensions start. */
  metadata?: SessionUiMetadata;
  /** Explicit display name installed before runtime startup and publication. */
  name?: string;
  initialModel?: AgentModel;
  /**
   * Thinking level for the brand new session; omit to resolve from settings
   * and pi defaults. Pi clamps it to the initial model's capabilities.
   */
  initialThinkingLevel?: ClientThinkingLevel;
  /**
   * Opaque label, echoed on this construction's startup progress so a browser
   * row with no session id yet can recognise its own.
   */
  startupToken?: string;
}

interface InternalStartSessionOptions extends StartSessionOptions {
  /** Internal inheritance only; never a session-creation tool or API option. */
  initialSessionState?: readonly SessionStateData[];
  creationProvenance?: SessionCreationProvenance;
  deferAnnouncement?: boolean;
}

function requirePromptText(value: unknown): string {
  if (typeof value !== "string") throw new Error("Prompt text is required");
  return value;
}

function parsePromptStreamingBehavior(value: unknown): QueuedPromptKind | undefined {
  if (value === undefined) return undefined;
  if (value === "steer" || value === "followUp") return value;
  throw new Error('Prompt streamingBehavior must be "steer" or "followUp"');
}

type SessionArchiveRepository = Pick<SessionArchiveStore, "list" | "get" | "archive" | "restore" | "isArchived"> & {
  archiveMany?: (sessions: readonly ArchiveSessionInput[]) => Promise<ArchivedSessionRecord[]>;
  deleteArchived?: (sessionId: string) => Promise<void>;
  deleteArchivedMany?: (sessionIds: readonly string[]) => Promise<string[]>;
};

export type PiSessionRef = SessionRouteRef;

export interface PiSessionListEntry {
  id: string;
  path: string;
  cwd: string;
  created: Date;
  modified: Date;
  /**
   * Number of `message` entries in the transcript. The streaming summary
   * scanner counts message lines by their leading bytes and a trailing `}`
   * without validating the JSON, so a final write read mid-flight can add a
   * transient +1; the count self-heals on the next listing once the line
   * completes.
   */
  messageCount: number;
  firstMessage: string;
  allMessagesText: string;
  interventionRequired?: boolean;
  agentSubsession?: boolean;
  metadata?: SessionUiMetadata;
  name?: string;
  parentSessionPath?: string;
}

/** A session file located by id without parsing its transcript. */
export interface ResolvedSessionFile {
  id: string;
  cwd: string;
  path: string;
}

interface WorkspaceArchiveCandidate extends SessionArchiveTreeCandidate {
  cwd: string;
  listEntry?: PiSessionListEntry;
  activeSession?: PiAgentSession;
  archivePath?: string;
}

interface BulkSessionRefContext {
  sessionsByCwd: Map<string, PiSessionListEntry[]>;
}

interface BulkArchivePlanItem {
  input: ArchiveSessionInput;
}

interface BulkDeletePlanItem {
  record: ArchivedSessionRecord;
}

interface SessionBatchExecutionResult<T> {
  successes: T[];
  failures: SessionBulkFailure[];
  skippedBusySessionIds: string[];
}

type AgentModel = NonNullable<SpawnSessionInvocation["model"]>;

type ModelScopeSource = "global" | "workspace";

interface ModelScopeContext {
  key: string;
  source: ModelScopeSource;
  /** Global scope controls are writable through the PI WEB picker. */
  editable: boolean;
}

interface ModelScopeSnapshot {
  /** Effective provider/model ids; null means every catalog model is enabled. */
  enabledIds: readonly string[] | null;
  /** Monotonic revision for this global or workspace scope. */
  revision: number;
}

interface SessionModelScopeCache {
  scopeKey: string;
  revision: number;
  catalogKey: string;
}

export interface PiSessionManager {
  getCwd(): string;
  getSessionId(): string;
  getSessionFile(): string | undefined;
  getBranch(): unknown[];
  getEntries?(): readonly unknown[];
  getTree?(): readonly ProjectableSessionTreeNode[];
  getLeafId(): string | null;
  getEntryCount?(): number;
  branch(branchFromId: string): void;
  resetLeaf(): void;
  getHeader?(): { parentSession?: string; timestamp?: string } | null | undefined;
  appendCustomEntry?(customType: string, data?: unknown): string;
  appendSessionInfo?(name: string): string;
}

export interface PiSessionManagerGateway {
  list(cwd: string): Promise<PiSessionListEntry[]>;
  verifyArchivedParent?(child: { id: string; path: string; parentSessionPath: string }, parentId: string, archivePath: string): Promise<boolean>;
  /**
   * Locate a session file by full header id equality, without parsing message
   * bodies or building a full workspace transcript listing.
   */
  resolveSessionFile(cwd: string, sessionId: string): Promise<ResolvedSessionFile | undefined>;
  /**
   * Locate a session file by id within the session folders that list the
   * given workspace paths, matching file names only (no transcript or
   * full-directory header reads). Gateways without it fall back to
   * `resolveSessionFile` per path.
   */
  findSessionFile?(sessionId: string, cwds: readonly string[]): Promise<ResolvedSessionFile | undefined>;
  /**
   * Drop any cached listing summary for a session file that was rewritten in
   * place (detach clears the header while keeping the inode): file identity
   * and size checks cannot detect such rewrites, so the scanner memo must be
   * told explicitly.
   */
  invalidateSessionFile(sessionFile: string): void;
  /**
   * Read the active transcript branch without creating a runtime or writing the file.
   * Resolves `undefined` when the transcript file is absent (never persisted or
   * externally removed): there is no disk snapshot, and the runtime branch
   * stays authoritative.
   */
  readBranch?(path: string): Promise<unknown[] | undefined>;
  /** Read all branches, sharing the read-only parsed snapshot with readBranch. */
  readEntries?(path: string): Promise<readonly unknown[] | undefined>;
  create(cwd: string, options?: { parentSession?: string }): PiSessionManager;
  /**
   * Cross-project listing of Pi's session stores (the default store plus any
   * env-configured session dir). Session cleanup scans every project at once;
   * cwd-scoped UI listings use `list`, while direct named lookups use
   * `resolveSessionFile`.
   */
  listAll(): Promise<PiSessionListEntry[]>;
  open(path: string): PiSessionManager;
}

interface PiExtensionError {
  extensionPath: string;
  event: string;
  error: string;
  stack?: string;
}

interface PiExtensionBindings {
  commandContextActions?: ExtensionCommandContextActions;
  uiContext?: ExtensionUIContext;
  mode?: "rpc";
  onError?: (error: PiExtensionError) => void;
}

export interface PiAgentSession {
  modelRuntime: ModelRuntime;
  /**
   * Narrow read/write of the SDK `SettingsManager`, exposing the warning
   * suppression flags consumed here (e.g. `anthropicExtraUsage`) and pi's
   * `enabledModels` model-scope setting. The warnings gate the Anthropic
   * subscription-auth billing warning the same way the TUI does; the enabled
   * models let the model picker read the effective scope and edit the global
   * scope (shared with the pi TUI) the way `showModelsSelector` does. A
   * workspace override is exposed separately and remains read-only.
   */
  settingsManager: {
    isProjectTrusted?(): boolean;
    getWarnings(): { anthropicExtraUsage?: boolean };
    setWarnings(warnings: { anthropicExtraUsage?: boolean }): void;
    getEnabledModels(): string[] | undefined;
    getProjectSettings?(): object;
    setEnabledModels(patterns: string[] | undefined): void;
  };
  sessionManager: PiSessionManager;
  scopedModels: readonly { model: AgentModel; thinkingLevel?: ClientThinkingLevel }[];
  /** Update the session's cycling scope, mirroring pi's `AgentSession.setScopedModels`. */
  setScopedModels(models: { model: AgentModel; thinkingLevel?: ClientThinkingLevel }[]): void;
  sessionId: string;
  sessionFile: string | undefined;
  sessionName: string | undefined;
  messages: readonly unknown[];
  /**
   * Narrow read of the SDK `AgentState`. Only the in-flight partial is consumed
   * here: `state.streamingMessage` is the current streamed assistant message
   * (an `AssistantMessage`) while a turn is mid-stream, and `undefined`
   * otherwise (idle, or during post-message tool execution). Used by
   * {@link PiSessionService.streamSnapshot} to seed a joining client.
   */
  readonly state: { readonly streamingMessage?: unknown };
  model: AgentModel | undefined;
  readonly routedModel?: { model: AgentModel } | undefined;
  thinkingLevel: ClientThinkingLevel;
  isStreaming: boolean;
  isCompacting: boolean;
  isBashRunning: boolean;
  pendingMessageCount: number;
  extensionRunner: {
    getRegisteredCommands(): readonly ({ invocationName: string; description?: string; sourceInfo?: { path: string } } & Pick<RegisteredCommand, "getArgumentCompletions">)[];
    getCommand(name: string): Pick<RegisteredCommand, "handler"> | undefined;
    createCommandContext(): Parameters<RegisteredCommand["handler"]>[1];
    getMarkdownTransformers(): MarkdownTransformer[];
    getUIContext(): ExtensionUIContext;
    setUIContext(uiContext?: ExtensionUIContext, mode?: "rpc"): void;
  };
  promptTemplates: readonly { name: string; description?: string; argumentHint?: string }[];
  resourceLoader: { getSkills(): { skills: readonly { name: string; description?: string }[] } };
  subscribe(listener: (event: unknown) => void): () => void;
  bindExtensions(bindings: PiExtensionBindings): Promise<void>;
  compact(instructions?: string): Promise<{ summary: string; tokensBefore: number }>;
  getUserMessagesForForking(): readonly { entryId: string; text: string }[];
  getSessionStats(): { sessionId: string; totalMessages: number; userMessages: number; assistantMessages: number; toolCalls: number; tokens: ClientSessionStatus["tokens"]; cost: number; contextUsage?: ClientSessionStatus["contextUsage"] | undefined };
  reload(options?: { beforeSessionStart?: () => void | Promise<void> }): Promise<void>;
  waitForIdle(): Promise<void>;
  getContextUsage(): ClientSessionStatus["contextUsage"] | undefined;
  prompt(text: string, options?: { streamingBehavior?: "steer" | "followUp"; images?: ImageContent[]; expandPromptTemplates?: boolean }): Promise<void>;
  sendCustomMessage(message: { customType: string; content: string; display: boolean; details?: unknown }, options?: { triggerTurn?: boolean; deliverAs?: "steer" | "followUp" | "nextTurn" }): Promise<void>;
  executeBash(command: string, onChunk?: (chunk: string) => void, options?: { excludeFromContext?: boolean }): Promise<{ output: string; exitCode: number | undefined; cancelled: boolean; truncated: boolean; fullOutputPath?: string }>;
  navigateTree?(targetId: string, options?: PiTreeNavigationOptions): Promise<{ editorText?: string; cancelled: boolean; aborted?: boolean; summaryEntry?: unknown }>;
  abortBranchSummary?(): void;
  abort(): Promise<void>;
  clearQueue(): { steering: string[]; followUp: string[] };
  getSteeringMessages(): readonly string[];
  getFollowUpMessages(): readonly string[];
  setModel(model: AgentModel): Promise<void>;
  cycleModel(direction?: "forward" | "backward"): Promise<{ model: AgentModel } | undefined>;
  getAvailableThinkingLevels(): ClientThinkingLevel[];
  setThinkingLevel(level: ClientThinkingLevel): void;
  cycleThinkingLevel(): ClientThinkingLevel | undefined;
  setSessionName(name: string): void;
  /**
   * Narrow re-expression of `AgentSession.agent` (an `@earendil-works/pi-agent-core`
   * `Agent`), exposing `streamFunction` — the resolved-auth/headers/retry "call
   * this model" function pi's own compaction/branch-summarization code uses
   * internally. Lets callers (e.g. session title generation) issue one-off model
   * calls without depending on pi-ai's deprecated `/compat` provider registry or
   * leaking the full `Agent`/`AgentSession` surface. Optional public queue APIs
   * support synchronous lossless mutation without widening existing fakes.
   */
  agent: { streamFunction: StreamFn } & Partial<QueueAgent>;
}

export interface PiSessionRuntime {
  readonly cwd: string;
  readonly session: PiAgentSession;
  /**
   * Live, runtime-scoped diagnostics/services used to compute session warnings.
   *
   * These mirror the SDK runtime and are recomputed whenever the runtime is
   * (re)built. `undefined` on lightweight/test runtimes that do not carry SDK
   * services; callers must treat missing sources as "no warnings".
   */
  readonly diagnostics?: readonly AgentSessionRuntimeDiagnostic[];
  readonly services?: AgentSessionServices;
  setRebindSession(rebindSession?: (session: PiAgentSession) => Promise<void>): void;
  fork(entryId: string, options?: PiForkOptions): Promise<{ cancelled: boolean; selectedText?: string }>;
  dispose(): Promise<void>;
}

interface PendingSessionOpen {
  sessionId: string;
  promise: Promise<ActiveSession<PiSessionRuntime>>;
}

interface CreateSessionRuntimeOptions extends Pick<InternalStartSessionOptions, "initialModel" | "initialThinkingLevel" | "creationProvenance" | "startupToken"> {
  notificationGeneration?: SessionNotificationGeneration;
  notifications?: "enabled" | "disabled";
  /**
   * What the user asked for, so startup progress can say "Creating" instead of
   * "Opening". Only `startSession()` creates a brand new session; every other
   * caller opens an existing one, so "open" is the default.
   */
  startupIntent?: "create" | "open";
  /** Cancels host-owned startup before the runtime becomes publicly active. */
  startupSignal?: AbortSignal;
}

/**
 * Read-only view of the background catalog refresher, so session startup can
 * state what it is concurrent with without being able to influence it.
 */
export interface CatalogRefreshStatus {
  isRefreshInFlight(): boolean;
}

/**
 * Publishes what a session startup is waiting on while it waits. Every call is
 * synchronous and event-only, so reporting never adds an await to session
 * creation and leaves no per-session state to unwind if creation fails.
 */
interface SessionStartupProgressReporter {
  report(stage: "runtime" | "extensions"): void;
  end(): void;
}

type NotificationClosePolicy =
  | { kind: "clear"; reason: SessionNotificationClearReason }
  | { kind: "defer" };

const CLEAR_RUNTIME_NOTIFICATIONS: NotificationClosePolicy = { kind: "clear", reason: "runtime-close" };
const DEFER_RUNTIME_NOTIFICATIONS: NotificationClosePolicy = { kind: "defer" };

function resourceDiagnosticToWarning(diagnostic: ResourceDiagnostic, source: string): SessionWarning {
  return {
    severity: diagnostic.type === "error" ? "error" : "warning",
    message: diagnostic.message,
    source,
    ...(diagnostic.path === undefined ? {} : { path: diagnostic.path }),
  };
}

function runtimeDiagnosticToWarning(diagnostic: AgentSessionRuntimeDiagnostic): SessionWarning {
  return { severity: diagnostic.type, message: diagnostic.message, source: "runtime" };
}

/**
 * Minimal structural view of a runtime's warning sources: the runtime setup
 * diagnostics plus the resource loader's per-collection diagnostics and
 * extension load errors. Narrowed to just what {@link collectRuntimeWarnings}
 * reads so the real SDK runtime and lightweight test doubles both satisfy it.
 */
export interface RuntimeWarningSources {
  readonly diagnostics?: readonly AgentSessionRuntimeDiagnostic[];
  readonly services?: {
    resourceLoader: {
      getSkills(): { diagnostics: readonly ResourceDiagnostic[] };
      getPrompts(): { diagnostics: readonly ResourceDiagnostic[] };
      getThemes(): { diagnostics: readonly ResourceDiagnostic[] };
      getExtensions(): { errors: readonly { path: string; error: string }[] };
    };
  };
}

/**
 * Compute the live warnings for a runtime by re-reading its current resource
 * loader diagnostics, extension load errors, and runtime setup diagnostics.
 *
 * This mimics the TUI recomputing warnings on every (re)bind: it reads the
 * runtime's current state rather than a cached snapshot, so a rebuilt runtime
 * yields fresh warnings. Runtimes without SDK services (e.g. test fakes)
 * contribute no warnings.
 */
export function collectRuntimeWarnings(runtime: RuntimeWarningSources): SessionWarning[] {
  const warnings: SessionWarning[] = [];
  for (const diagnostic of runtime.diagnostics ?? []) warnings.push(runtimeDiagnosticToWarning(diagnostic));
  const resourceLoader = runtime.services?.resourceLoader;
  if (resourceLoader !== undefined) {
    for (const diagnostic of resourceLoader.getSkills().diagnostics) warnings.push(resourceDiagnosticToWarning(diagnostic, "skill"));
    for (const diagnostic of resourceLoader.getPrompts().diagnostics) warnings.push(resourceDiagnosticToWarning(diagnostic, "prompt"));
    for (const diagnostic of resourceLoader.getThemes().diagnostics) warnings.push(resourceDiagnosticToWarning(diagnostic, "theme"));
    for (const error of resourceLoader.getExtensions().errors) {
      warnings.push({ severity: "error", message: `${error.path}: ${error.error}`, source: "extension", path: error.path });
    }
  }
  return warnings;
}

/**
 * Verbatim TUI wording for the Anthropic subscription-auth billing notice. Kept
 * character-for-character in sync with `ANTHROPIC_SUBSCRIPTION_AUTH_WARNING` in
 * the SDK's interactive mode as the wire fallback. Browser presentation metadata
 * allows translation without matching this English string.
 */
const ANTHROPIC_SUBSCRIPTION_AUTH_WARNING =
  "Anthropic subscription auth is active. Third-party harness usage draws from extra usage and is billed per token, not your Claude plan limits. Manage extra usage at https://claude.ai/settings/usage.";

/** Mirror of the SDK TUI `isAnthropicSubscriptionAuthKey` (subscription API keys start with `sk-ant-oat`). */
function isAnthropicSubscriptionAuthKey(apiKey: string | undefined): boolean {
  return typeof apiKey === "string" && apiKey.startsWith("sk-ant-oat");
}

/**
 * Dismiss id for the Anthropic subscription-auth billing notice. This is `pi`'s
 * own `WarningSettings` key verbatim (`anthropicExtraUsage`): we carry the
 * coupling `pi` already defines rather than inventing a parallel vocabulary, and
 * {@link dismissSessionWarning} maps it back to `setWarnings`.
 */
const ANTHROPIC_EXTRA_USAGE_DISMISS_ID = "anthropicExtraUsage";

/**
 * Port of the TUI `maybeWarnAboutAnthropicSubscriptionAuth` gate/trigger, computed
 * live from the session's current model, stored Anthropic credential, and warning
 * settings. Returns the billing warning when the active provider is `anthropic`
 * and auth is a subscription credential (stored `oauth`, or an `sk-ant-oat` API
 * key), unless suppressed via `getWarnings().anthropicExtraUsage === false`.
 *
 * The stored credential is read synchronously (matching the TUI's `oauth` branch
 * and the documented `sk-ant-oat` key trigger) so warnings stay part of the
 * synchronous live status computation.
 */
export function anthropicSubscriptionWarning(
  session: Pick<PiAgentSession, "model" | "settingsManager">,
  authPath?: string,
): SessionWarning | undefined {
  if (session.settingsManager.getWarnings().anthropicExtraUsage === false) return undefined;
  if (session.model?.provider !== "anthropic") return undefined;
  const credential = readStoredCredential("anthropic", authPath);
  if (credential === undefined) return undefined;
  const isSubscriptionAuth = credential.type === "oauth"
    ? true
    : isAnthropicSubscriptionAuthKey(credential.key);
  if (!isSubscriptionAuth) return undefined;
  return {
    severity: "warning",
    message: ANTHROPIC_SUBSCRIPTION_AUTH_WARNING,
    presentation: { kind: "anthropicSubscriptionAuth" },
    source: "anthropic",
    dismiss: { id: ANTHROPIC_EXTRA_USAGE_DISMISS_ID },
  };
}

/**
 * Durably suppress a dismissable session warning by mapping its opaque dismiss
 * id back to the concrete `pi` suppression it represents. Only known ids are
 * honored; unknown ids throw so a stale/forged client cannot silently no-op.
 *
 * This is the single place provider-specific suppression lives: the wire type,
 * parser, and UI stay agnostic. Adding a future dismissable warning is a
 * server-only change here plus a `dismiss` id on its producer.
 */
export function dismissSessionWarning(
  session: Pick<PiAgentSession, "settingsManager">,
  dismissId: string,
): void {
  if (dismissId !== ANTHROPIC_EXTRA_USAGE_DISMISS_ID) {
    throw new Error(`Unknown session warning dismiss id: ${dismissId}`);
  }
  session.settingsManager.setWarnings({ ...session.settingsManager.getWarnings(), anthropicExtraUsage: false });
}

interface CreateAgentRuntimeOptions {
  cwd: string;
  agentDir: string;
  sessionManager: PiSessionManager;
  delegationToolsEnabled: boolean;
  initialModel?: AgentModel;
  initialThinkingLevel?: ClientThinkingLevel;
}

type PiWebRuntimeFactoryOptions = Parameters<CreateAgentSessionRuntimeFactory>[0] & {
  delegationToolsEnabled?: boolean;
  initialModel?: AgentModel;
  initialThinkingLevel?: ClientThinkingLevel;
};

type PiWebCreateAgentSessionRuntimeFactory = (
  options: PiWebRuntimeFactoryOptions
) => ReturnType<CreateAgentSessionRuntimeFactory>;

type CreateAgentRuntime = (createRuntime: PiWebCreateAgentSessionRuntimeFactory, options: CreateAgentRuntimeOptions) => Promise<PiSessionRuntime>;

function defaultCreateAgentRuntime(createRuntime: PiWebCreateAgentSessionRuntimeFactory, options: CreateAgentRuntimeOptions): Promise<PiSessionRuntime> {
  if (!(options.sessionManager instanceof SessionManager)) throw new Error("Default runtime creation requires an SDK SessionManager");
  const runtimeFactory = createRuntimeWithOneShotSessionOptions(createRuntime, options.initialModel, options.initialThinkingLevel, options.delegationToolsEnabled);
  return createAgentSessionRuntime(runtimeFactory, {
    cwd: options.cwd,
    agentDir: options.agentDir,
    sessionManager: options.sessionManager,
  });
}

function createRuntimeWithOneShotSessionOptions(
  createRuntime: PiWebCreateAgentSessionRuntimeFactory,
  initialModel: AgentModel | undefined,
  initialThinkingLevel: ClientThinkingLevel | undefined,
  delegationToolsEnabled: boolean,
): CreateAgentSessionRuntimeFactory {
  // These inputs belong only to the session being opened. A later runtime
  // replacement resolves its own model and delegation capability, and restores
  // the thinking level from the existing session file.
  let pendingInitialModel = initialModel;
  let pendingInitialThinkingLevel = initialThinkingLevel;
  let pendingDelegationToolsEnabled: boolean | undefined = delegationToolsEnabled;
  return async (options) => {
    const model = pendingInitialModel;
    const thinkingLevel = pendingInitialThinkingLevel;
    const toolsEnabled = pendingDelegationToolsEnabled;
    pendingInitialModel = undefined;
    pendingInitialThinkingLevel = undefined;
    pendingDelegationToolsEnabled = undefined;
    return createRuntime({
      ...options,
      ...(model === undefined ? {} : { initialModel: model }),
      ...(thinkingLevel === undefined ? {} : { initialThinkingLevel: thinkingLevel }),
      ...(toolsEnabled === undefined ? {} : { delegationToolsEnabled: toolsEnabled }),
    });
  };
}

type SpawnSessionFn = (input: SpawnSessionInvocation) => Promise<SpawnSessionResult>;

export function createPiWebCustomToolDefinitions(
  cwd: string,
  delegationEnabled: boolean,
  spawn?: SpawnSessionFn,
  subsessions?: SubsessionToolDeps,
  askUserEnabled = false,
  messaging?: SendSessionMessageToolDeps,
  checkSelfArchive?: CheckSelfArchive,
) {
  return [
    createPiWebEditToolDefinition(cwd),
    createRequestHumanInterventionToolDefinition(),
    createArchiveSelfToolDefinition(checkSelfArchive),
    // Messaging does not grant delegation or child-management capabilities.
    ...(messaging === undefined ? [] : [createSendSessionMessageToolDefinition(cwd, messaging)]),
    ...(delegationEnabled && spawn !== undefined ? [createSpawnSessionToolDefinition(cwd, { spawn })] : []),
    ...(delegationEnabled && subsessions !== undefined ? createSubsessionToolDefinitions(cwd, subsessions) : []),
    // Asking the user is not delegation: the questions land in the session the
    // user is already watching, so tracked children may ask too.
    ...(askUserEnabled ? [createAskUserToolDefinition()] : []),
  ];
}

/**
 * Error collected from a `project_trust` handler, mirroring the per-extension
 * errors the SDK's `emitProjectTrustEvent` returns (its `extensionPath` and
 * `error` fields are what the reported message needs).
 */
export interface WebProjectTrustExtensionError {
  extensionPath: string;
  error: string;
}

/**
 * The slice of the SDK's `LoadExtensionsResult` the trust event emitter reads:
 * each pre-trust extension's path and its registered `project_trust` handlers.
 * Narrowing keeps this module free of the SDK's full `Extension` internals; a
 * real `LoadExtensionsResult` (as handed to the resource loader's
 * `resolveProjectTrust` callback) is structurally assignable to it.
 */
export interface WebProjectTrustExtensionSet {
  extensions: {
    path: string;
    handlers: Map<string, readonly ((event: ProjectTrustEvent, ctx: ProjectTrustContext) => unknown)[]>;
  }[];
}

/**
 * Inputs for {@link resolveWebProjectTrusted} — the web mirror of the inputs
 * the SDK's `resolveProjectTrusted` takes.
 */
export interface WebProjectTrustResolution {
  cwd: string;
  /**
   * The pre-trust extension set the SDK loaded for this resolution (user/global
   * extensions; project-local ones are not loaded yet because trust is still
   * unresolved). When present, those extensions may decide trust via the
   * `project_trust` event.
   */
  extensionsResult?: WebProjectTrustExtensionSet;
  /** The agent dir's trust store; `remember`-ed decisions are written here. */
  trustStore: ProjectTrustStore;
  /** Settings manager whose `defaultProjectTrust` applies when nothing decided. */
  settingsManager: SettingsManager;
  /**
   * Reports a `project_trust` handler error, mirroring the SDK's
   * `onExtensionError`.
   */
  onExtensionError?: (message: string) => void;
}

/**
 * Run the `project_trust` event over a pre-trust extension set, mirroring
 * `emitProjectTrustEvent` in the SDK's `dist/core/extensions/runner.js`. That
 * helper is not part of the package's public exports (the main index exports
 * only the `ProjectTrust*` types and `ProjectTrustStore`, and the package's
 * `exports` map blocks subpath imports, so `resolveProjectTrusted`/
 * `emitProjectTrustEvent` are not callable from here), so PI WEB reimplements
 * its documented decision loop over the SDK-provided extension objects: per
 * extension, the registered `project_trust` handlers run in order; the first
 * handler returning `yes`/`no` decides and `undecided` falls through to the
 * next handler/extension; a throwing handler is collected as an error and
 * later handlers still get their chance.
 */
export async function emitWebProjectTrustEvent(
  extensionsResult: WebProjectTrustExtensionSet,
  event: ProjectTrustEvent,
  ctx: ProjectTrustContext,
): Promise<{ result?: ProjectTrustEventResult; errors: WebProjectTrustExtensionError[] }> {
  const errors: WebProjectTrustExtensionError[] = [];
  for (const extension of extensionsResult.extensions) {
    // A single extension may register multiple handlers for the same event.
    // The handlers map is keyed exactly as the extension registered it, so a
    // `project_trust` key guarantees `ProjectTrustHandler` entries — the same
    // assumption the SDK's emitProjectTrustEvent makes.
    const handlers = extension.handlers.get("project_trust");
    if (handlers === undefined || handlers.length === 0) continue;
    for (const handler of handlers) {
      try {
        const handlerResult: unknown = await handler(event, ctx);
        // The SDK reads `trusted` straight off the handler result, so a
        // non-object would throw there; PI WEB reports it as a handler error
        // and lets the next handler/extension try.
        if (typeof handlerResult !== "object" || handlerResult === null) {
          errors.push({ extensionPath: extension.path, error: "project_trust handler returned a non-object result" });
          continue;
        }
        const trusted = "trusted" in handlerResult ? handlerResult.trusted : undefined;
        if (trusted === "undecided") {
          continue;
        }
        // Rebuild the decision so only the documented `trusted`/`remember`
        // fields carry over — the SDK's resolver reads exactly those two.
        const remember = "remember" in handlerResult ? handlerResult.remember : undefined;
        return {
          result: {
            trusted: trusted === "yes" ? "yes" : "no",
            ...(remember === true ? { remember: true } : {}),
          },
          errors,
        };
      } catch (error) {
        errors.push({
          extensionPath: extension.path,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }
  return { errors };
}

/**
 * PI WEB's headless project-trust context. `hasUI` is false because there is
 * no browser trust prompt (chartered behavior: `ask` never loads untrusted
 * resources), so the UI methods are inert — the same no-UI shape the SDK
 * passes when pi runs without a trust UI. The host mode is `rpc`, mirroring
 * how PI WEB binds its session extension contexts.
 */
function webProjectTrustContext(cwd: string): ProjectTrustContext {
  return {
    cwd,
    mode: "rpc",
    hasUI: false,
    ui: {
      select: () => Promise.resolve(undefined),
      confirm: () => Promise.resolve(false),
      input: () => Promise.resolve(undefined),
      notify: () => undefined,
    },
  };
}

/**
 * Resolve whether a workspace's project-local `.pi/` resources may load, the
 * way `pi` resolves it — a faithful mirror of the SDK's `resolveProjectTrusted`
 * (`dist/core/project-trust.js`, also not a public export). PI WEB has no
 * browser trust prompt, so the precedence is, in order:
 *
 * 1. Nothing trust-requiring under `cwd` → trusted.
 * 2. Pre-trust extensions (user/global — project-local ones are not loaded
 *    yet) may decide via the `project_trust` event; `remember: true` persists
 *    the decision to the agent dir's `trust.json`. Handler errors are reported
 *    through {@link WebProjectTrustResolution.onExtensionError} and never
 *    abort resolution.
 * 3. Otherwise the saved `trust.json` decision wins.
 * 4. Otherwise `defaultProjectTrust` decides (`always` trusts; `never`/`ask`
 *    do not — `ask` cannot prompt in the browser, matching `pi` run without a
 *    trust UI).
 */
export async function resolveWebProjectTrusted(resolution: WebProjectTrustResolution): Promise<boolean> {
  const { cwd, trustStore, settingsManager } = resolution;
  if (!hasTrustRequiringProjectResources(cwd)) return true;
  if (resolution.extensionsResult) {
    const { result, errors } = await emitWebProjectTrustEvent(
      resolution.extensionsResult,
      { type: "project_trust", cwd },
      webProjectTrustContext(cwd),
    );
    for (const error of errors) {
      resolution.onExtensionError?.(`Extension "${error.extensionPath}" project_trust error: ${error.error}`);
    }
    if (result) {
      const trusted = result.trusted === "yes";
      if (result.remember === true) {
        trustStore.set(cwd, trusted);
      }
      return trusted;
    }
  }
  const saved = trustStore.get(cwd);
  if (saved !== null) return saved;
  return settingsManager.getDefaultProjectTrust() === "always";
}

/**
 * Resource-loader options that append PI WEB's own system-prompt sections.
 *
 * `appendSystemPromptOverride` composes with what the loader already resolved,
 * so the operator's `SYSTEM.md` / `APPEND_SYSTEM.md` files keep their content
 * and PI WEB's sections land after them. Returns `undefined` when there is
 * nothing to append, leaving the loader exactly as pi configures it.
 */
export function piWebResourceLoaderOptions(
  appendSystemPromptSections: readonly string[],
): CreateAgentSessionServicesOptions["resourceLoaderOptions"] | undefined {
  if (appendSystemPromptSections.length === 0) return undefined;
  return { appendSystemPromptOverride: (base: string[]) => [...base, ...appendSystemPromptSections] };
}

function createDefaultRuntimeFactory(
  sessionEvents: PiSessionEventConnections,
  modelRuntime: ModelRuntime,
  sessionManagers: Pick<PiSessionManagerGateway, "open">,
  spawn?: SpawnSessionFn,
  subsessions?: SubsessionToolDeps & SubsessionCompletionDeliveryDeps,
  askUserEnabled = false,
  appendSystemPromptSections: readonly string[] = [],
  messaging?: SendSessionMessageToolDeps,
  checkSelfArchive?: CheckSelfArchive,
): PiWebCreateAgentSessionRuntimeFactory {
  return async ({ cwd, agentDir, sessionManager, sessionStartEvent, initialModel, initialThinkingLevel, delegationToolsEnabled }) => {
    const parentSessionFile = sessionManager.getHeader()?.parentSession;
    const parentHeader = parentSessionFile === undefined ? undefined : await readSessionHeaderSummary(parentSessionFile);
    const resourceLoaderOptions = piWebResourceLoaderOptions([
      ...appendSystemPromptSections,
      ...(parentHeader === undefined ? [] : [`<pi_web_session_context>\nParent session ID: ${parentHeader.id}\n</pi_web_session_context>`]),
    ]);
    // PI WEB always honors pi's project-trust model. When the workspace ships
    // trust-requiring resources, trust is resolved exactly once, mirroring the
    // SDK's flow: the resource loader first loads the pre-trust extension set
    // (user/global; project-local ones stay out) and calls back with it, so
    // those extensions may decide via the `project_trust` event; the resolved
    // value then lands in the SettingsManager before any project-local
    // resource (extensions, packages, settings, prompts) loads. With no
    // browser trust prompt, an untrusted project's resources are skipped
    // (matching `pi` run without a UI). Projects without trust-requiring
    // resources skip resolution entirely and are trusted, as before.
    const eventBus = createEventBus();
    const builtinFactories = await getBuiltinExtensionFactories();
    // Resolved before session_start. The bridge shares the same delegation
    // policy as core tools, including tracked-child and global disablement.
    let dispatchEnabled = false;
    const sessionDispatch = createExtensionSessionDispatch(cwd, {
      ...(spawn === undefined ? {} : { spawn }),
      isEnabled: () => dispatchEnabled,
    });
    const projectTrustRequiring = hasTrustRequiringProjectResources(cwd);
    const settingsManager = SettingsManager.create(cwd, agentDir, { projectTrusted: !projectTrustRequiring });
    // Pre-session-creation trust failures (`project_trust` handler errors)
    // land in the runtime diagnostics next to the services diagnostics,
    // exactly as the CLI appends its project-trust diagnostics.
    const projectTrustDiagnostics: AgentSessionRuntimeDiagnostic[] = [];
    const services: AgentSessionServices = await createAgentSessionServices({
      cwd,
      agentDir,
      modelRuntime,
      settingsManager,
      resourceLoaderOptions: {
        ...resourceLoaderOptions, eventBus,
        extensionFactories: [
          ...builtinFactories, sessionDispatch, createExtensionSessionMetadata, ...(subsessions === undefined ? [] : [createSubsessionCompletionDelivery(subsessions)]),
        ],
      },
      ...(projectTrustRequiring
        ? {
            resourceLoaderReloadOptions: {
              resolveProjectTrust: async ({ extensionsResult }) =>
                resolveWebProjectTrusted({
                  cwd,
                  trustStore: new ProjectTrustStore(agentDir),
                  settingsManager,
                  extensionsResult,
                  onExtensionError: (message) => projectTrustDiagnostics.push({ type: "warning", message }),
                }),
            },
          }
        : {}),
    });
    const modelOptions = await resolveSessionModelOptions({
      services,
      hasExistingSession: sessionManager.buildSessionContext().messages.length > 0,
      ...(initialModel === undefined ? {} : { initialModel }),
      ...(initialThinkingLevel === undefined ? {} : { initialThinkingLevel }),
    });
    services.diagnostics.push(...modelOptions.diagnostics);
    const resolvedDelegationToolsEnabled = delegationToolsEnabled
      ?? await sessionAllowsDelegationTools(sessionManager, sessionManagers);
    dispatchEnabled = resolvedDelegationToolsEnabled;
    const customTools = createPiWebCustomToolDefinitions(cwd, resolvedDelegationToolsEnabled, spawn, subsessions, askUserEnabled, messaging, checkSelfArchive);
    const result = await createAgentSessionFromServices({
      services,
      sessionManager,
      customTools,
      ...(sessionStartEvent === undefined ? {} : { sessionStartEvent }),
      ...(modelOptions.model === undefined ? {} : { model: modelOptions.model }),
      ...(modelOptions.thinkingLevel === undefined ? {} : { thinkingLevel: modelOptions.thinkingLevel }),
      ...(modelOptions.scopedModels.length === 0 ? {} : { scopedModels: modelOptions.scopedModels }),
    });
    sessionEvents.register(result.session, eventBus);
    return { ...result, services, diagnostics: [...projectTrustDiagnostics, ...services.diagnostics] };
  };
}

type PiWebEditToolDetails = EditToolDetails | { preview: EditPreviewResult; presentation: { kind: "editPreviewComputed" } } | undefined;

function createPiWebEditToolDefinition(cwd: string) {
  const editTool = createEditToolDefinition(cwd);
  return defineTool<typeof editTool.parameters, PiWebEditToolDetails>({
    name: editTool.name,
    label: editTool.label,
    description: editTool.description,
    ...(editTool.promptSnippet === undefined ? {} : { promptSnippet: editTool.promptSnippet }),
    ...(editTool.promptGuidelines === undefined ? {} : { promptGuidelines: editTool.promptGuidelines }),
    parameters: editTool.parameters,
    ...(editTool.renderShell === undefined ? {} : { renderShell: editTool.renderShell }),
    ...(editTool.prepareArguments === undefined ? {} : { prepareArguments: editTool.prepareArguments }),
    ...(editTool.executionMode === undefined ? {} : { executionMode: editTool.executionMode }),
    async execute(toolCallId, params, signal, onUpdate, ctx) {
      const preview = await computeEditPreview(params.path, params.edits, cwd);
      if (signal?.aborted !== true) {
        onUpdate?.({ content: [{ type: "text", text: "Edit preview computed." }], details: { preview, presentation: { kind: "editPreviewComputed" } } });
      }
      return editTool.execute(toolCallId, params, signal, onUpdate, ctx);
    },
  });
}

export interface PiSessionServiceDependencies {
  sessionEvents?: PiSessionEventConnections;
  agentDir: string;
  sessionManager: PiSessionManagerGateway;
  archiveStore?: SessionArchiveRepository;
  createRuntime?: PiWebCreateAgentSessionRuntimeFactory;
  createAgentRuntime?: CreateAgentRuntime;
  modelRuntime: ModelRuntime;
  heartbeatIntervalMs?: number;
  /** Minimum idle age for runtime eviction. Zero disables eviction. */
  sessionIdleEvictionMs?: number;
  /** Monotonic time for runtime idleness, independent of persisted timestamps. */
  idleNow?: () => number;
  onSessionRuntimeEvicted?: (cwd: string) => void | Promise<void>;
  /** Refresh browser session lists after agent-requested archival. */
  onSessionArchived?: (cwd: string) => void | Promise<void>;
  workspaceActivity?: Pick<WorkspaceActivityService, "applySessionStatus" | "applySessionActivity" | "removeSession" | "reconcileSessionActivity" | "applySessionIntervention">;
  /**
   * When provided, `spawn_session` is available to sessions whose creation
   * provenance permits delegation, scoped to the project's workspaces.
   * Omit to keep the capability disabled.
   */
  spawnTargets?: SpawnTargetResolver;
  /** Project boundary for relationship-free messaging, independent of spawning flags. */
  messageTargets?: SpawnTargetResolver;
  /** Disable session messaging even when a project-scope resolver is available. Defaults to true. */
  sessionMessagesEnabled?: boolean;
  /** Allow messages to any session on this machine; does not broaden spawning or control. Defaults to false. */
  crossProjectSessionMessages?: boolean;
  /**
   * When true (and `spawnTargets` is provided), the tracked-subsession
   * tools are available to sessions whose creation provenance permits
   * delegation. On by default; the operator opts out via config or environment.
   */
  subsessionsEnabled?: boolean;
  /**
   * When true, `ask_user` is available to every session, so an agent can post a
   * question set to the browser. Independent of the delegation capabilities: the
   * questions reach the user of the asking session, not another session.
   */
  askUserEnabled?: boolean;
  /**
   * Deployment facts appended to every session's system prompt, after the
   * operator's own pi prompt files. Empty in ordinary installs; sessiond fills
   * it with container environment facts in Docker deployments.
   */
  appendSystemPromptSections?: readonly string[];
  /** Daemon-lifetime open-dialog state; defaults to an in-memory store in tests. */
  pendingExtensionDialogStore?: PendingExtensionDialogStore;
  /**
   * How long an extension dialog with no extension-set `timeout` waits for an
   * answer before the daemon auto-cancels it; `0` waits forever. A tuning
   * knob, not a gate: extension dialogs are always on.
   */
  extensionDialogsTimeoutMs?: number;
  /** Structured logger for notable runtime events (e.g. spawns). */
  logger?: PiSessionLogger;
  /** Authoritative daemon-owned pins; required when cleanup requests skipPinned. */
  sessionPins?: { pinnedSessionIds(): Promise<string[]> };
  /** Clock seam for cleanup planning tests. */
  now?: () => Date;
  /** Daemon-lifetime notification state, injected by sessiond in production. */
  notificationStore?: SessionNotificationStore;
  /** Durable daemon-owned unread state; defaults to an in-memory store in tests. */
  unreadStore?: SessionUnreadStore;
  /** Initial retry delay for durable unread publication failures. */
  unreadPublicationRetryDelayMs?: number;
  /**
   * Called when unread state changed, so the machine status projection can
   * recompute. The unread catalog itself stays the authority for unread detail.
   */
  onUnreadChanged?: (hasNewCompletion: boolean) => void;
  /**
   * Lets session startup report that provider model lists are refreshing while
   * a session is being constructed. Omit to report the startup phase alone.
   */
  catalogRefreshStatus?: CatalogRefreshStatus;
  /**
   * Live global config reader for attachments.
   * Read fresh at request time so Settings edits apply without a daemon restart.
   * When omitted, built-in
   * defaults apply, with the project-local layer supported for attachments only.
   */
  config?: Pick<PiWebConfigService, "read">;
}

const IDLE_EVICTION_SWEEP_MS = 60_000;
// Selected-session polling is every 30 seconds when realtime is unavailable.
const PASSIVE_SESSION_READ_GRACE_MS = 60_000;

type SessionOpenOptions = Pick<CreateSessionRuntimeOptions, "notificationGeneration" | "notifications"> & { writableOnly?: boolean; passiveRead?: boolean; expectedSessionFile?: string };

export class PiSessionService implements SessionRouteService {
  private readonly active = new Map<string, ActiveSession<PiSessionRuntime>>();
  private readonly sessionEvents: PiSessionEventConnections;
  private readonly pendingSessionOpens = new Map<string, PendingSessionOpen>();
  /**
   * Sessions whose extension binding is still in flight. A `session_start`
   * dialog parks that window before the session ever becomes active, so this
   * is the only way the dialog answer/cancel and status paths can reach it;
   * {@link getOrOpen} never consults it, keeping every other operation gated
   * on full readiness.
   */
  private readonly startupSessions = new Map<string, PiAgentSession>();
  private readonly activities = new Map<string, Omit<SessionActivity, "sessionId" | "runtimePresentation"> & { runtimePresentation: RuntimeActivityPresentation }>();
  private readonly heartbeat: NodeJS.Timeout;
  private readonly idleNow: () => number;
  private readonly idleTracker: SessionIdleTracker<PiAgentSession>;
  private readonly passiveSessionReadAt = new WeakMap<PiAgentSession, number>();
  private readonly sessionIdleEvictionMs: number;
  private readonly idleEvictionTimer: NodeJS.Timeout | undefined;
  private readonly onSessionRuntimeEvicted: PiSessionServiceDependencies["onSessionRuntimeEvicted"];
  private idleEvictionStopped = false;
  private idleEvictionSweeping = false;
  private readonly idleEvictions = new Map<string, Promise<void>>();
  private readonly statistics = new SessionStatistics();
  private readonly commandService: SessionCommandService<PiAgentSession>;
  /** Runtime-identity gate held while Pi may await abandoned-branch summarization. */
  private readonly treeNavigations = new WeakSet<PiAgentSession>();
  private readonly publishedSessionNames = new WeakMap<PiAgentSession, { sessionId: string; name: string | undefined }>();
  /**
   * Bare live leaf selected without an appended summary entry. Recording that
   * leaf distinguishes the unpersisted move from a later runtime append that
   * can anchor the selected branch on disk.
   */
  private readonly unpersistedTreeBranchLeaves = new WeakMap<PiAgentSession, string | null>();
  /** Latest prepared text belongs to the session, never to a browser's unsent draft. */
  private readonly suggestedInputs = new Map<string, string>();
  /** Counts async operations that may append an entry before they settle. */
  private readonly sessionEntryMutationCounts = new WeakMap<PiAgentSession, number>();
  private readonly manualCompactionEnded = new WeakSet<PiAgentSession>();
  /** Exempt only a command's own prompt receipt while it invokes guarded session control. */
  private readonly extensionCommandExecution = new AsyncLocalStorage<ExtensionCommandExecution>();
  readonly mcpAuthFlows = new McpAuthFlowService();
  private readonly runtimeMessageCounts = new WeakMap<PiAgentSession, number>();
  private readonly lastAgentProgressTimes = new WeakMap<PiAgentSession, string>();
  private readonly interventionStates = new WeakMap<PiAgentSession, boolean>();
  /** Fresh tool intent only: reopening a transcript never replays archival. */
  private readonly selfArchiveRequests = new WeakMap<PiAgentSession, { sessionId: string; toolCallId: string; persisted: boolean; settled: boolean }>();
  private readonly selfArchiveScheduled = new WeakSet<PiAgentSession>();
  private readonly archivingSessionIds = new Set<string>();
  private sessionLifecycleRevision = 0;
  private readonly selfArchiveOperations = new Set<Promise<void>>();
  private selfArchiveStopped = false;
  private readonly onSessionArchived: PiSessionServiceDependencies["onSessionArchived"];
  private readonly snapshotMessageCounts = new WeakMap<readonly unknown[], number>();
  private readonly pendingPromptEchoes = new WeakMap<PiAgentSession, { userIndex: number; message: ReturnType<typeof userMessage> }[]>();
  private readonly publishedAssistantPartials = new WeakMap<PiAgentSession, unknown>();
  private readonly assistantStreamIds = new WeakMap<PiAgentSession, string>();
  /** Settings-wide queue preventing enabled-model read/modify/write races across sessions. */
  private modelScopeMutationQueue: Promise<void> = Promise.resolve();
  /** Global and workspace-owned enabled-model states; live session scopes project one entry lazily. */
  private readonly modelScopeStates = new Map<string, ModelScopeSnapshot>();
  /** Coalesces initialization reads independently for the global and each workspace scope. */
  private readonly modelScopeInitializations = new Map<string, Promise<ModelScopeSnapshot>>();
  /** Monotonic revision published for global scope changes and consumed by clients. */
  private modelScopeRevision = 0;
  /** Last scope/catalog revision projected into each runtime, synchronized lazily on use. */
  private readonly modelScopeCache = new WeakMap<PiAgentSession, SessionModelScopeCache>();
  /** Runtime/session-identity reservations for operations that must not overlap tree navigation. */
  private readonly treeExclusiveRuntimeOperationCounts = new WeakMap<PiSessionRuntime, number>();
  private readonly treeExclusiveSessionOperationCounts = new Map<string, number>();
  /** Parent id/file identity -> one inbox shared by all completion delivery paths. */
  private readonly subsessionInboxes = new Map<string, SubsessionCompletionInbox>();
  private readonly subsessionDeliveringParents = new WeakSet<PiAgentSession>();
  private readonly subsessionDeliveryTimers = new Map<PiAgentSession, { timer: ReturnType<typeof setTimeout>; delayMs: number }>();
  private readonly subsessionDeliveryRetries = new WeakMap<PiAgentSession, number>();
  private subsessionDeliveryStopped = false;
  private readonly compactionPromptQueues = new Map<string, QueuedPrompt[]>();
  private readonly compactionDrainTimers = new Map<string, NodeJS.Timeout>();
  private readonly authLossWarnings = new Set<string>();
  /** Tracked subsession id -> the parent session id that spawned it. */
  private readonly subsessionParents = new Map<string, string>();
  /** Parent session id -> the set of tracked subsession ids it spawned. */
  private readonly subsessionChildren = new Map<string, Set<string>>();
  /** Tracked subsession id -> persisted recovery details for the child. */
  private readonly subsessionLinks = new Map<string, TrackedSubsessionLink>();
  /** Parent id/file identities whose persisted links have already been loaded. */
  private readonly subsessionHydratedParents = new Set<string>();
  /**
   * Tracked subsession id -> whether a completion notification is armed.
   * Armed when the child's agent starts a run or a prompt fails before starting
   * one (not for standalone commands or compaction); completion disarms it.
   */
  private readonly subsessionNotifyArmed = new Map<string, boolean>();
  private readonly archiveStore: SessionArchiveRepository;
  private readonly agentDir: string;
  private readonly sessionManager: PiSessionManagerGateway;
  private readonly createRuntime: PiWebCreateAgentSessionRuntimeFactory;
  private readonly createAgentRuntime: CreateAgentRuntime;
  private readonly modelRuntime: ModelRuntime;
  private readonly workspaceActivity: Pick<WorkspaceActivityService, "applySessionStatus" | "applySessionActivity" | "removeSession" | "reconcileSessionActivity" | "applySessionIntervention"> | undefined;
  private readonly spawnTargets: SpawnTargetResolver | undefined;
  private readonly messageTargets: SpawnTargetResolver | undefined;
  private readonly crossProjectSessionMessages: boolean;
  private readonly logger: PiSessionLogger;
  private readonly queueCompatibility = new QueueCompatibilityGuard<PiAgentSession>((session, err) => {
    this.logger.info({ sessionId: session.sessionId, err }, "Disabled SDK-dependent queue controls after an incompatible queue interface");
  });
  private readonly activityMarker: SessionActivityMarker;
  private readonly now: () => Date;
  private readonly notificationStore: SessionNotificationStore;
  private readonly notificationGenerationBySession = new WeakMap<PiAgentSession, SessionNotificationGeneration>();
  /** Last idle-poll transcript file resolution per runtime, throttled; entries die with their runtime. */
  private readonly idleSessionFileResolutions = new WeakMap<PiAgentSession, { at: number; path: string | undefined }>();
  private readonly unreadStore: SessionUnreadStore;
  private unreadEligibilityRevision = 0;
  private readonly pendingExtensionDialogStore: PendingExtensionDialogStore;
  private readonly extensionDialogsTimeoutMs: number;
  /** The parked extension Promise resolvers behind the store's open dialogs. */
  private readonly dialogWaiters = new ExtensionDialogWaiters();
  private readonly catalogRefreshStatus: CatalogRefreshStatus | undefined;
  private readonly config: Pick<PiWebConfigService, "read"> | undefined;
  private readonly sessionPins: PiSessionServiceDependencies["sessionPins"];
  private readonly unreadPublicationRetryInitialMs: number;
  private readonly onUnreadChanged: ((hasNewCompletion: boolean) => void) | undefined;
  private readonly pendingUnreadMutations: SessionUnreadMutation[] = [];
  private unreadPublication: Promise<void> | undefined;
  private unreadPublicationFailure: unknown;
  private unreadPublicationFlushRequested = false;
  private unreadPublicationRetryTimer: NodeJS.Timeout | undefined;
  private unreadPublicationRetryDelayMs: number;
  private unreadPublicationStopped = false;

  constructor(private readonly events: SessionEventHub, deps: PiSessionServiceDependencies) {
    this.archiveStore = deps.archiveStore ?? new SessionArchiveStore();
    this.onSessionArchived = deps.onSessionArchived;
    this.sessionPins = deps.sessionPins;
    this.agentDir = deps.agentDir;
    this.sessionManager = deps.sessionManager;
    this.modelRuntime = deps.modelRuntime;
    this.spawnTargets = deps.spawnTargets;
    this.messageTargets = deps.sessionMessagesEnabled === false ? undefined : deps.messageTargets ?? deps.spawnTargets;
    this.crossProjectSessionMessages = deps.crossProjectSessionMessages ?? false;
    this.logger = deps.logger ?? noopLogger;
    this.now = deps.now ?? (() => new Date());
    this.activityMarker = new SessionActivityMarker({
      now: () => this.now().getTime(),
      onError: (error) => { this.logger.info({ err: error }, "Could not update advisory session activity marker"); },
    });
    this.notificationStore = deps.notificationStore ?? new SessionNotificationStore();
    this.unreadStore = deps.unreadStore ?? new SessionUnreadStore();
    this.onUnreadChanged = deps.onUnreadChanged;
    this.pendingExtensionDialogStore = deps.pendingExtensionDialogStore ?? new PendingExtensionDialogStore();
    this.extensionDialogsTimeoutMs = deps.extensionDialogsTimeoutMs ?? DEFAULT_EXTENSION_DIALOGS_TIMEOUT_MS;
    this.catalogRefreshStatus = deps.catalogRefreshStatus;
    this.config = deps.config;
    this.unreadPublicationRetryInitialMs = Math.max(
      0,
      deps.unreadPublicationRetryDelayMs ?? DEFAULT_UNREAD_PUBLICATION_RETRY_MS,
    );
    this.unreadPublicationRetryDelayMs = this.unreadPublicationRetryInitialMs;
    // Subsessions are gated behind their own flag, and they
    // also require the spawn capability (they share its project-scope resolver).
    const subsessionsActive = this.spawnTargets !== undefined && deps.subsessionsEnabled === true;
    this.sessionEvents = deps.sessionEvents ?? new PiSessionEventConnections();
    const createRuntime = deps.createRuntime ?? createDefaultRuntimeFactory(
      this.sessionEvents,
      this.modelRuntime,
      this.sessionManager,
      this.spawnTargets === undefined ? undefined : (input) => this.spawnSession(input),
      !subsessionsActive ? undefined : {
        spawn: (input) => this.spawnSubsession(input),
        archive: (parentSessionId, sessionId, parentSessionFile) => this.archiveSubsession(parentSessionId, sessionId, parentSessionFile),
        stop: (parentSessionId, sessionId, parentSessionFile) => this.stopSubsession(parentSessionId, sessionId, parentSessionFile),
        resume: (parentSessionId, sessionId, prompt, parentSessionFile) => this.resumeSubsession(parentSessionId, sessionId, prompt, parentSessionFile),
        list: (parentSessionId, parentSessionFile) => this.listSubsessions(parentSessionId, parentSessionFile),
        join: (parentSessionId, parentSessionFile, toolCallId) => this.joinSubsessions(parentSessionId, parentSessionFile, toolCallId),
        prepare: (parentSessionId, parentSessionFile) => this.prepareSubsessionDelivery(parentSessionId, parentSessionFile),
        check: (parentSessionId, sessionId, parentSessionFile, toolCallId) => this.checkSubsession(parentSessionId, sessionId, parentSessionFile, toolCallId),
        read: (parentSessionId, sessionId, query, parentSessionFile, toolCallId) => this.readSubsession(parentSessionId, sessionId, query, parentSessionFile, toolCallId),
      },
      deps.askUserEnabled === true,
      deps.appendSystemPromptSections ?? [],
      this.messageTargets === undefined ? undefined : {
        crossProjectSessionMessages: this.crossProjectSessionMessages,
        send: (input) => this.sendSessionMessage(input),
      },
      (sessionId) => this.checkSelfArchive(sessionId),
    );
    this.createRuntime = (options) => {
      const event = options.sessionStartEvent;
      if (event?.reason === "fork" && event.previousSessionFile !== undefined) {
        const source = [...this.active.values()].find((active) => active.runtime.session.sessionFile === event.previousSessionFile)?.runtime.session.sessionManager
          ?? this.sessionManager.open(event.previousSessionFile);
        const inherited = this.inheritableSessionState(source);
        // Native forks copy historical entries, potentially before a later opt-out.
        // Reset their live interpretation before installing the source's current state.
        options.sessionManager.appendCustomEntry(SESSION_STATE_RESET_CUSTOM_TYPE, { version: 1 });
        this.appendInheritedSessionState(options.sessionManager, inherited);
      }
      return createRuntime(options);
    };
    this.createAgentRuntime = deps.createAgentRuntime ?? defaultCreateAgentRuntime;
    this.workspaceActivity = deps.workspaceActivity;
    this.idleNow = deps.idleNow ?? (() => performance.now());
    this.idleTracker = new SessionIdleTracker(this.idleNow);
    this.sessionIdleEvictionMs = deps.sessionIdleEvictionMs ?? 0;
    this.onSessionRuntimeEvicted = deps.onSessionRuntimeEvicted;
    if (this.sessionIdleEvictionMs > 0) {
      const interval = Math.max(1000, Math.min(this.sessionIdleEvictionMs, IDLE_EVICTION_SWEEP_MS));
      this.idleEvictionTimer = setInterval(() => { void this.evictIdleSessions(); }, interval);
      this.idleEvictionTimer.unref();
    }
    this.heartbeat = setInterval(() => { this.publishHeartbeats(); }, deps.heartbeatIntervalMs ?? 2000);
    this.commandService = new SessionCommandService(
      (sessionId) => this.getActive(this.activeSessionRef(sessionId)),
      (sessionId, text) => this.prompt(this.activeSessionRef(sessionId), text, undefined, undefined, { echoUserMessage: false }),
      events,
      {
        onSessionNameChanged: (session) => { this.publishSessionName(session); },
        onCompactionStart: (session) => {
          this.beginSessionEntryMutation(session, "compact the session");
          this.manualCompactionEnded.delete(session);
          this.publishActivity(session, { kind: "compacting" }, "active");
          this.publishStatus(session);
        },
        onCompactionEnd: (session, result, detail) => {
          this.endSessionEntryMutation(session);
          // The SDK terminal event carries the authoritative aborted flag, even
          // when an extension cancels by throwing an otherwise ordinary error.
          if (!this.manualCompactionEnded.delete(session) && result === "error") {
            this.publishCompactionOutcome(session, { reason: "manual", errorMessage: `Compaction failed: ${detail ?? "Unknown error"}` });
          }
          this.publishStatus(session);
        },
        reloadSession: (session) => this.reloadSessionRuntime(session),
        getSessionTree: (session) => {
          if (typeof session.sessionManager.getTree !== "function" || typeof session.navigateTree !== "function") return undefined;
          return projectSessionTree(session.sessionManager.getTree(), session.sessionManager.getLeafId());
        },
        hasActiveWork: (session) => this.hasActiveWork(session),
        isTreeNavigationActive: (session) => this.treeNavigations.has(session),
        runSessionReplacement: (session, operation) => this.runTreeExclusiveOperation(
          [{ sessionId: session.sessionId, session }],
          "Stop current session activity before replacing the session",
          operation,
        ),
      },
      { listSessionNames: (cwd) => this.listSessionNames(cwd) },
    );
  }

  activeCount(): number {
    return this.active.size;
  }

  notificationCatalog(): SessionNotificationCatalogSnapshot {
    return this.notificationStore.catalogSnapshot();
  }

  async reconcileUnreadWorkspaces(cwds: Iterable<string>): Promise<void> {
    this.unreadEligibilityRevision += 1;
    await this.publishUnreadMutations(this.unreadStore.reconcileWorkspaces(cwds));
  }

  async unreadCatalog(): Promise<SessionUnreadCatalogSnapshot> {
    await this.publishUnreadMutations([]);
    return this.unreadStore.durableCatalogSnapshot();
  }

  async acknowledgeUnread(sessionId: string, request: SessionUnreadAcknowledgeRequest): Promise<SessionUnreadCatalogSnapshot> {
    const result = this.unreadStore.acknowledge(sessionId, {
      ...request,
      cwd: canonicalizeStoredCwd(request.cwd),
    });
    await this.publishUnreadMutations(result.mutations);
    return this.unreadStore.durableCatalogSnapshot();
  }

  async markUnread(sessionId: string, cwd: string): Promise<SessionUnreadCatalogSnapshot> {
    const canonicalCwd = canonicalizeStoredCwd(cwd);
    const eligibilityRevision = this.unreadEligibilityRevision;
    const rows = await this.list(canonicalCwd);
    const row = rows.find((candidate) => candidate.id === sessionId && cwdPathsEqual(candidate.cwd, canonicalCwd));
    // Validation performs I/O. A concurrent archive/delete/rebind must not let
    // its stale result recreate state after lifecycle cleanup has removed it.
    if (eligibilityRevision !== this.unreadEligibilityRevision
      || row === undefined || row.archived === true || row.persisted !== true || row.agentSubsession === true) {
      throw new Error("Session is not eligible to be marked unread");
    }
    await this.publishUnreadMutations(this.unreadStore.markUnread(sessionId, canonicalCwd));
    return this.unreadStore.durableCatalogSnapshot();
  }

  notificationInbox(ref: PiSessionRef): SessionNotificationInboxSnapshot {
    return this.notificationStore.inboxSnapshot(ref.id, canonicalizeStoredCwd(ref.cwd));
  }

  dismissNotification(
    ref: PiSessionRef,
    request: Omit<SessionNotificationDismissRequest, "cwd">,
  ): SessionNotificationInboxSnapshot {
    const result = this.notificationStore.dismissNotification(
      ref.id,
      canonicalizeStoredCwd(ref.cwd),
      request.daemonInstanceId,
      request.notificationId,
    );
    this.publishNotificationMutations(result.mutations);
    return result.snapshot;
  }

  dismissAllNotifications(
    ref: PiSessionRef,
    request: Omit<SessionNotificationDismissAllRequest, "cwd">,
  ): SessionNotificationInboxSnapshot {
    const result = this.notificationStore.dismissAll(
      ref.id,
      canonicalizeStoredCwd(ref.cwd),
      request.daemonInstanceId,
      request.throughOrder,
      request.throughOverflowWatermark,
    );
    this.publishNotificationMutations(result.mutations);
    return result.snapshot;
  }

  async cleanupPreview(request: NormalizedSessionCleanupRequest): Promise<ClientSessionCleanupPreviewResponse> {
    return previewResponseFromPlan(await this.cleanupPlan(request));
  }

  async cleanup(request: NormalizedSessionCleanupRequest): Promise<ClientSessionCleanupExecuteResponse> {
    const plan = await this.cleanupPlan(request);
    if (plan.deleteRecords.length > 0 && this.archiveStore.deleteArchived === undefined && this.archiveStore.deleteArchivedMany === undefined) throw new Error("Archive store does not support deletion");

    const archived = await this.executeArchiveBatch(plan.archiveInputs);
    if (archived.failures.length > 0) throw new Error(archived.failures.map((failure) => `${failure.sessionId}: ${failure.error}`).join("; "));
    const deleted = await this.executeDeleteArchivedBatch(plan.deleteRecords);
    if (deleted.failures.length > 0) throw new Error(deleted.failures.map((failure) => `${failure.sessionId}: ${failure.error}`).join("; "));
    const skippedBusySessionIds = new Set([...plan.skippedBusySessionIds, ...archived.skippedBusySessionIds, ...deleted.skippedBusySessionIds]);

    return summarizeSessionCleanupExecution({
      archiveInputs: archived.successes,
      deleteRecords: deleted.successes,
      thresholds: plan.thresholds,
      generatedAt: plan.generatedAt,
      skippedBusySessionIds: [...skippedBusySessionIds],
      ...(plan.skippedPinnedSessionIds === undefined ? {} : { skippedPinnedSessionIds: plan.skippedPinnedSessionIds }),
    });
  }

  async dispose(): Promise<void> {
    this.idleEvictionStopped = true;
    clearInterval(this.idleEvictionTimer);
    if (this.idleEvictions.size > 0) await Promise.all(this.idleEvictions.values());
    this.subsessionDeliveryStopped = true;
    for (const session of this.subsessionDeliveryTimers.keys()) this.clearSubsessionDelivery(session);
    this.selfArchiveStopped = true;
    await Promise.all(this.selfArchiveOperations);
    this.mcpAuthFlows.dispose();
    this.unreadPublicationStopped = true;
    this.clearUnreadPublicationRetry();
    clearInterval(this.heartbeat);
    this.clearCompactionDrainTimers();
    // Same startup-park hazard as closeActive(): settle `session_start` dialogs
    // of sessions still binding extensions before awaiting their pending opens.
    for (const sessionId of this.startupSessions.keys()) this.endSessionExtensionDialogs(sessionId);
    const pendingOpens = this.pendingSessionOpenPromises();
    if (pendingOpens.length > 0) await Promise.allSettled(pendingOpens);
    const activeSessions = Array.from(new Set(this.active.values()));
    for (const active of activeSessions) {
      this.forgetUnreadActivity(active.runtime.session);
      this.endSessionExtensionDialogs(active.runtime.session.sessionId);
    }
    this.active.clear();
    this.pendingSessionOpens.clear();
    this.startupSessions.clear();
    this.suggestedInputs.clear();
    this.activities.clear();
    this.compactionPromptQueues.clear();
    this.authLossWarnings.clear();
    this.subsessionParents.clear();
    this.subsessionChildren.clear();
    this.subsessionLinks.clear();
    this.subsessionHydratedParents.clear();
    this.subsessionNotifyArmed.clear();
    this.subsessionInboxes.clear();
    this.notificationStore.clearAll("service-dispose");
    try {
      const teardowns = await Promise.allSettled(activeSessions.map(async (active) => {
        active.unsubscribe();
        active.runtime.setRebindSession(undefined);
        this.workspaceActivity?.removeSession(active.runtime.session.sessionId, active.runtime.session.sessionManager.getCwd());
        try {
          await this.abortSessionOperations(active.runtime.session);
        } finally {
          await active.runtime.dispose();
        }
      }));
      for (const teardown of teardowns) {
        if (teardown.status === "rejected") throw teardown.reason;
      }
    } finally {
      this.extensionCommandExecution.disable();
      this.events.mediaIndex.clear();
      await this.activityMarker.dispose();
    }
    await this.publishUnreadMutations([]);
  }

  /** Recover cold-session intervention flags without opening agent runtimes. */
  async restoreInterventionState(): Promise<void> {
    const [sessions, archives] = await Promise.all([this.sessionManager.listAll(), this.archiveStore.list()]);
    const archived = new Set(archives.map((record) => record.sessionId));
    for (const session of sessions) {
      if (archived.has(session.id) || this.active.has(session.id)) continue;
      this.workspaceActivity?.applySessionIntervention(session.cwd, session.id, session.interventionRequired === true);
    }
  }

  /** Keep real ancestry separate from the shortcut used to count through omitted archives. */
  private async applyArchivedParents(
    current: ReadonlyMap<string, Partial<ClientSession> & { id: string }>,
    archived: readonly ArchivedSessionRecord[],
    entries: readonly PiSessionListEntry[],
    scoped: boolean,
  ): Promise<void> {
    if (archived.length === 0 || current.size === 0) return;
    const paths = new Set<string>();
    for (const { path } of current.values()) {
      if (path !== undefined && path !== "") paths.add(normalizeSessionPath(path));
    }
    const missing = [...current.values()].filter(({ parentSessionPath }) => parentSessionPath !== undefined
      && parentSessionPath !== "" && !paths.has(normalizeSessionPath(parentSessionPath)));
    if (missing.length === 0) return;
    const byId = new Map(entries.map((entry) => [entry.id, entry]));
    const parents = new Map<string, ArchivedSessionRecord | undefined>();
    for (const record of archived) {
      const path = record.originalPath ?? byId.get(record.sessionId)?.path;
      if (path === undefined || path === "") continue;
      const key = normalizeSessionPath(path);
      parents.set(key, parents.has(key) ? undefined : record);
    }
    for (const row of missing) {
      const { id, path, parentSessionPath } = row;
      if (parentSessionPath === undefined) continue;
      const parent = parents.get(normalizeSessionPath(parentSessionPath));
      if (parent === undefined) continue;
      if (row.agentSubsession !== true && path !== undefined && parent.archivePath !== undefined
        && await this.sessionManager.verifyArchivedParent?.({ id, path, parentSessionPath }, parent.sessionId, parent.archivePath) === true) {
        row.agentSubsession = true;
      }
      if (!scoped) continue;
      let ancestor: ArchivedSessionRecord | undefined = parent;
      const seen = new Set<string>();
      while (ancestor !== undefined && !seen.has(ancestor.sessionId)) {
        seen.add(ancestor.sessionId);
        const next = ancestor.parentSessionPath ?? byId.get(ancestor.sessionId)?.parentSessionPath;
        if (next === undefined || next === "") break;
        const key = normalizeSessionPath(next);
        if (paths.has(key)) {
          if (path !== undefined && key !== normalizeSessionPath(path)) row.archiveTreeParentPath = next;
          break;
        }
        ancestor = parents.get(key);
      }
    }
  }

  async list(cwd: string, options?: { archived: false; includeSessionId?: string }): Promise<ClientSession[]> {
    const [sessions, archivedRecords] = await Promise.all([this.sessionManager.list(cwd), this.archiveStore.list()]);
    const sessionsById = new Map(sessions.map((session) => [session.id, session]));
    const archivedForCwd = archivedRecords.filter((record) => record.cwd === cwd);
    const archivedById = new Map(archivedForCwd.map((record) => [record.sessionId, record]));
    for (const record of archivedForCwd) {
      this.publishNotificationMutations(this.notificationStore.clearSession(record.sessionId, "archive-reconcile"));
    }
    const unarchivedById = new Map(sessions.filter((session) => !archivedById.has(session.id))
      .map((session) => [session.id, clientSessionFromListEntry(session)]));
    // Pi can fork before the first conversational entry without creating a file.
    // Enumerate already-hosted runtimes only; listing must not open cold sessions.
    for (const active of new Set(this.active.values())) {
      const session = active.runtime.session;
      if (!cwdPathsEqual(session.sessionManager.getCwd(), cwd) || archivedById.has(session.sessionId)) continue;
      const listed = unarchivedById.get(session.sessionId);
      const tracked = this.subsessionLinkForActiveChild(session) !== undefined;
      if (listed !== undefined) {
        // Match the file too: a clone with the same id must not inherit a
        // live runtime's classification. Disk rows otherwise use the scanner.
        if (session.sessionFile !== undefined && sessionPathsEqual(listed.path, session.sessionFile)) {
          if (tracked) listed.agentSubsession = true;
          listed.interventionRequired = this.statusInterventionRequired(session);
        }
        continue;
      }
      const info = clientSessionFromActiveSession(session);
      info.interventionRequired = this.statusInterventionRequired(session);
      if (tracked) info.agentSubsession = true;
      unarchivedById.set(session.sessionId, info);
    }
    await this.applyArchivedParents(unarchivedById, archivedForCwd, sessions, options !== undefined);
    const unarchivedSessions = [...unarchivedById.values()].sort((a, b) => Date.parse(b.modified) - Date.parse(a.modified));
    const reconcilableSessionIds = this.reconcilableSessionIds(cwd, unarchivedSessions.map((session) => session.id), archivedById);
    this.workspaceActivity?.reconcileSessionActivity(cwd, reconcilableSessionIds);
    for (const session of unarchivedSessions) {
      if (!this.active.has(session.id)) this.workspaceActivity?.applySessionIntervention(cwd, session.id, session.interventionRequired === true);
    }
    await this.publishUnreadMutations(this.unreadStore.reconcileCwd(canonicalizeStoredCwd(cwd), reconcilableSessionIds));
    // Reconciliation needs the full membership index, but a scoped browser list
    // only needs the archive row for an explicit or remembered selection.
    const requestedArchives = options === undefined ? archivedForCwd
      : options.includeSessionId === undefined ? [] : [archivedById.get(options.includeSessionId)].filter(isDefined);
    const archivedSessions = requestedArchives
      .map((record) => clientSessionFromArchivedRecord(record, sessionsById.get(record.sessionId)))
      .filter(isDefined)
      .sort((a, b) => Date.parse(b.modified) - Date.parse(a.modified));
    return [...unarchivedSessions, ...archivedSessions];
  }

  /**
   * Find a session's working directory from its id alone, for links that do not
   * name a workspace. Only places PI WEB already shows are searched: hosted
   * runtimes, the archive index, and the session folders of `workspaceCwds`.
   * Read-only: no runtime is opened.
   */
  async findSession(sessionId: string, workspaceCwds: readonly string[]): Promise<{ id: string; cwd: string } | undefined> {
    const active = this.active.get(sessionId);
    if (active !== undefined) return { id: sessionId, cwd: active.runtime.cwd };
    const archived = await this.archiveStore.get(sessionId);
    if (archived !== undefined) return { id: sessionId, cwd: archived.cwd };
    const file = this.sessionManager.findSessionFile === undefined
      ? await this.findSessionFileInEachWorkspace(sessionId, workspaceCwds)
      : await this.sessionManager.findSessionFile(sessionId, workspaceCwds);
    return file === undefined ? undefined : { id: file.id, cwd: file.cwd };
  }

  private async findSessionFileInEachWorkspace(sessionId: string, workspaceCwds: readonly string[]): Promise<ResolvedSessionFile | undefined> {
    for (const cwd of workspaceCwds) {
      const file = await this.sessionManager.resolveSessionFile(cwd, sessionId);
      if (file !== undefined) return file;
    }
    return undefined;
  }

  /** Read-only plugin catalog: do not open runtimes or reconcile unread/activity state. */
  async listCatalogSessions(cwd: string, signal?: AbortSignal, archivedFilter?: boolean): Promise<readonly Omit<PluginSessionSnapshot, "pinned">[]> {
    signal?.throwIfAborted();
    const [entries, archives] = await Promise.all([this.sessionManager.list(cwd), this.archiveStore.list()]);
    signal?.throwIfAborted();
    const archived = archives.filter((record) => cwdPathsEqual(record.cwd, cwd));
    const archivedIds = new Set(archived.map((record) => record.sessionId));
    type CatalogRow = Pick<ClientSession, "id" | "cwd"> & Partial<Pick<ClientSession, "path" | "parentSessionPath" | "agentSubsession" | "name" | "metadata" | "created" | "modified" | "archived" | "archivedAt">>;
    const rows = new Map<string, CatalogRow>();
    const runtimes = new Map<string, PiAgentSession>();
    if (archivedFilter !== true) {
      for (const entry of entries) if (!archivedIds.has(entry.id)) rows.set(entry.id, clientSessionFromListEntry(entry));
      for (const active of new Set(this.active.values())) {
        const session = active.runtime.session;
        if (!cwdPathsEqual(session.sessionManager.getCwd(), cwd) || archivedIds.has(session.sessionId)) continue;
        const row = rows.get(session.sessionId);
        // A disk clone with the same id must not inherit another file's runtime.
        if (row !== undefined && (row.path === undefined || session.sessionFile === undefined || !sessionPathsEqual(row.path, session.sessionFile))) continue;
        runtimes.set(session.sessionId, session);
        const header = session.sessionManager.getHeader?.();
        const headerCreated = header?.timestamp;
        const tracked = this.subsessionLinkForActiveChild(session);
        const parentSessionPath = row?.parentSessionPath ?? header?.parentSession ?? tracked?.parentSessionFile;
        const metadata = metadataFromActiveSession(session);
        const created = row?.created ?? (headerCreated !== undefined && Number.isFinite(Date.parse(headerCreated)) ? new Date(headerCreated).toISOString() : undefined);
        // Scanner dates match native cleanup eligibility. A hosted-only runtime's
        // header records creation, not its most recent activity.
        rows.set(session.sessionId, {
          id: session.sessionId,
          cwd: session.sessionManager.getCwd(),
          ...(session.sessionFile === undefined ? {} : { path: session.sessionFile }),
          ...(parentSessionPath === undefined ? {} : { parentSessionPath }),
          ...(row?.agentSubsession === true || tracked !== undefined ? { agentSubsession: true } : {}),
          ...(session.sessionName === undefined ? {} : { name: session.sessionName }),
          ...(metadata === undefined ? {} : { metadata }),
          ...(created === undefined ? {} : { created }),
          ...(row?.modified === undefined ? {} : { modified: row.modified }),
        });
      }
      await this.applyArchivedParents(rows, archived, entries, false);
      signal?.throwIfAborted();
    }
    if (archivedFilter !== false) {
      const entriesById = new Map(entries.map((entry) => [entry.id, entry]));
      for (const record of archived) {
        const entry = entriesById.get(record.sessionId);
        const created = record.created ?? entry?.created.toISOString();
        const modified = record.modified ?? entry?.modified.toISOString();
        // Legacy records may lack transcript/path fields required by the client
        // list helper; their archive identity and known dates are still usable.
        const row = clientSessionFromArchivedRecord(record, entry) ?? {
          id: record.sessionId,
          cwd: record.cwd,
          ...(record.originalPath === undefined ? {} : { path: record.originalPath }),
          ...(record.parentSessionPath === undefined ? {} : { parentSessionPath: record.parentSessionPath }),
          ...(record.agentSubsession === true ? { agentSubsession: true } : {}),
          ...(created === undefined ? {} : { created }),
          ...(modified === undefined ? {} : { modified }),
          archived: true,
          archivedAt: record.archivedAt,
        };
        rows.set(row.id, row);
      }
    }
    const relationship = sessionRelationships(rows.values());
    return [...rows.values()].sort((a, b) => (b.modified === undefined ? 0 : Date.parse(b.modified)) - (a.modified === undefined ? 0 : Date.parse(a.modified))).map((row) => {
      const runtime = runtimes.get(row.id);
      return Object.freeze({
        id: row.id,
        cwd: row.cwd,
        ...relationship(row),
        ...(row.name === undefined ? {} : { name: row.name }),
        ...(row.metadata === undefined ? {} : { metadata: structuredClone(row.metadata) }),
        archived: row.archived === true,
        created: row.created ?? null,
        modified: row.modified ?? null,
        archivedAt: row.archived === true ? row.archivedAt ?? null : null,
        runtime: runtime === undefined ? "not-hosted" : this.hasActiveWork(runtime) ? "busy" : "idle",
      } satisfies Omit<PluginSessionSnapshot, "pinned">);
    });
  }

  async start(cwd: string, options: StartSessionOptions = {}): Promise<ClientSession> {
    return this.startSession(cwd, options);
  }

  /** Publish a host-owned conversation without submitting an initial prompt. */
  async createHostedSession(cwd: string, signal: AbortSignal): Promise<{ readonly id: string }> {
    const created = await this.startManagedSession(cwd, signal);
    return Object.freeze({ id: created.id });
  }

  /** Atomically start and prompt one visible host-owned, non-delegating session. */
  async startOneShotRun(
    cwd: string,
    text: unknown,
    signal: AbortSignal,
    options: { model?: string; thinkingLevel?: ClientThinkingLevel } = {},
  ): Promise<{ readonly id: string; readonly completion: Promise<void>; readonly model?: string; readonly thinkingLevel?: ClientThinkingLevel }> {
    const promptText = requirePromptText(text);
    return this.startManagedSession(cwd, signal, promptText, options);
  }

  private async startManagedSession(
    cwd: string,
    signal: AbortSignal,
    promptText?: string,
    options: { model?: string; thinkingLevel?: ClientThinkingLevel } = {},
  ): Promise<{ readonly id: string; readonly completion: Promise<void>; readonly model?: string; readonly thinkingLevel?: ClientThinkingLevel }> {
    signal.throwIfAborted();
    let initialModel: AgentModel | undefined;
    if (options.model !== undefined) {
      await this.modelRuntime.refresh({ allowNetwork: false });
      signal.throwIfAborted();
      // Catalog membership alone does not mean the provider still has credentials
      // or is configured. Host overrides must be available after the refresh.
      initialModel = this.modelRuntime.getAvailableSnapshot().find((model) => modelScopeId(model) === options.model);
      if (initialModel === undefined) {
        throw Object.assign(new Error(`Model unavailable: ${options.model}`), { code: "PI_SESSION_MODEL_UNAVAILABLE" });
      }
    }
    const active = await this.create(
      this.sessionManager.create(cwd),
      cwd,
      {
        startupIntent: "create", creationProvenance: "host-one-shot", startupSignal: signal,
        ...(initialModel === undefined ? {} : { initialModel }),
      },
    );
    const { session } = active.runtime;
    try {
      signal.throwIfAborted();
      // Startup extensions may change the model. Never submit with a fallback
      // when the caller requested an exact model.
      if (options.model !== undefined && (session.model === undefined || modelScopeId(session.model) !== options.model)) {
        throw Object.assign(new Error(`Requested model is not active: ${options.model}`), { code: "PI_SESSION_MODEL_UNAVAILABLE" });
      }
      if (options.thinkingLevel !== undefined) {
        // Do not pass requested thinking into startup: the SDK can silently
        // clamp it before we have the actual model's supported levels.
        if (!session.getAvailableThinkingLevels().includes(options.thinkingLevel)) {
          throw Object.assign(new Error(`Thinking level unavailable: ${options.thinkingLevel}`), { code: "PI_SESSION_THINKING_UNAVAILABLE" });
        }
        session.setThinkingLevel(options.thinkingLevel);
        if (session.thinkingLevel !== options.thinkingLevel) {
          throw Object.assign(new Error(`Thinking level was not applied: ${options.thinkingLevel}`), { code: "PI_SESSION_THINKING_UNAVAILABLE" });
        }
      }
      const settings = {
        ...(session.model === undefined ? {} : { model: modelScopeId(session.model) }),
        thinkingLevel: session.thinkingLevel,
      };
      const created = this.announceCreatedSession(active, cwd);
      // Publication transfers lifetime ownership to normal hosting. Plugin
      // cancellation after this point must not abort this or later user work.
      const completion = promptText === undefined ? Promise.resolve() : this.submitInitialRunPrompt(session, promptText);
      return Object.freeze({ id: created.id, completion, ...settings });
    } catch (error) {
      try {
        await this.closeActive(session.sessionId);
      } catch (cleanupError) {
        throw new AggregateError(
          [error, cleanupError],
          `Failed to clean up managed session ${session.sessionId} after startup failed`,
          { cause: cleanupError },
        );
      }
      throw error;
    }
  }

  private async startSession(cwd: string, options: InternalStartSessionOptions): Promise<ClientSession> {
    const metadata = options.metadata === undefined ? undefined : requireSessionUiMetadata(options.metadata);
    const name = options.name === undefined ? undefined : requireInitialSessionName(options.name);
    const manager = this.sessionManager.create(cwd, options.parentSession === undefined ? undefined : { parentSession: options.parentSession });
    const inheritedState = options.initialSessionState ?? (options.parentSession === undefined ? [] : this.inheritableSessionState(this.sessionManager.open(options.parentSession)));
    this.appendInheritedSessionState(manager, inheritedState);
    if (metadata !== undefined) {
      if (manager.appendCustomEntry === undefined) throw new Error("Session manager does not support UI metadata initialization");
      manager.appendCustomEntry(SESSION_UI_METADATA_CUSTOM_TYPE, { version: 1, metadata });
    }
    if (name !== undefined) {
      if (manager.appendSessionInfo === undefined) throw new Error("Session manager does not support initial naming");
      manager.appendSessionInfo(name);
    }
    const active = await this.create(
      manager,
      cwd,
      {
        startupIntent: "create",
        ...(options.startupToken === undefined ? {} : { startupToken: options.startupToken }),
        ...(options.initialModel === undefined ? {} : { initialModel: options.initialModel }),
        ...(options.initialThinkingLevel === undefined ? {} : { initialThinkingLevel: options.initialThinkingLevel }),
        ...(options.creationProvenance === undefined ? {} : { creationProvenance: options.creationProvenance }),
      },
    );
    return options.deferAnnouncement === true
      ? clientSessionFromActiveSession(active.runtime.session)
      : this.announceCreatedSession(active, cwd, options.parentSession);
  }

  private announceCreatedSession(
    active: ActiveSession<PiSessionRuntime>,
    cwd: string,
    parentSession?: string,
    agentSubsession?: boolean,
  ): ClientSession {
    const { session } = active.runtime;
    const created: ClientSession = {
      ...clientSessionFromActiveSession(session),
      cwd,
      ...(parentSession === undefined ? {} : { parentSessionPath: parentSession }),
      ...(agentSubsession === true ? { agentSubsession: true } : {}),
    };
    // Broadcast so other clients (and the spawning agent's UI) can add the new
    // session to their list without a manual reload.
    this.events.publishGlobal({ type: "session.created", session: created });
    return created;
  }

  /**
   * Start a new session on behalf of a LLM and deliver an initial prompt to it.
   * The target cwd is constrained to a workspace of the same registered project
   * as the spawning session so the new session is visible in the web UI.
   */
  async spawnSession(input: SpawnSessionInvocation): Promise<SpawnSessionResult> {
    if (this.spawnTargets === undefined) throw new Error("Spawning sessions is disabled");
    const decision = await this.spawnTargets.resolveSpawnTarget(input.spawningCwd, input.cwd);
    if (!decision.allowed) throw spawnTargetError(decision);
    // A model spec overrides the inherited model. Only a spec resolves
    // against the spawning session; the default path must not depend on it.
    const model = input.modelSpec === undefined
      ? input.model
      : await this.resolveSpawnModel({ id: input.spawningSessionId, cwd: input.spawningCwd }, input.modelSpec);
    const created = await this.startSession(decision.cwd, {
      initialSessionState: await this.sessionStateForSpawn(input.spawningSessionId, input.spawningCwd),
      ...(input.metadata === undefined ? {} : { metadata: input.metadata }),
      ...(input.name === undefined ? {} : { name: input.name }),
      ...(model === undefined ? {} : { initialModel: model }),
      ...(input.thinkingLevel === undefined ? {} : { initialThinkingLevel: input.thinkingLevel }),
    });
    const modelUsed = this.active.get(created.id)?.runtime.session.model;
    if (input.awaitCommand === true) {
      try {
        await this.runDispatchedInitialCommand(created, input.prompt);
      } catch (error) {
        throw new Error(`Created session ${created.id} in ${decision.cwd}, but its initial command failed: ${errorMessage(error)}`, { cause: error });
      }
    } else {
      await this.prompt(created, input.prompt);
    }
    this.logger.info(
      { spawningCwd: input.spawningCwd, sessionId: created.id, cwd: decision.cwd, promptLength: input.prompt.length },
      "spawn_session started a new session",
    );
    return {
      sessionId: created.id,
      cwd: decision.cwd,
      ...(modelUsed === undefined ? {} : { model: modelSpecOf(modelUsed) }),
    };
  }

  private async runDispatchedInitialCommand(ref: PiSessionRef, text: string): Promise<void> {
    await this.assertWritable(ref);
    const session = await this.getOrOpen(ref);
    const invocation = parseInitialExtensionCommand(text);
    if (invocation === undefined) throw new Error("Expected a /command invocation");
    const command = session.extensionRunner.getCommand(invocation.name);
    if (command === undefined) throw new Error(`Extension command /${invocation.name} is not registered in the destination session`);
    if (session.isStreaming || session.isCompacting) throw new Error("Destination session is busy");
    // Pi's prompt() reports command exceptions as extension events and resolves.
    // A dispatch receipt must reject on those exceptions, and never fall back to a model prompt.
    const submission: ExtensionCommandSubmission = { session, active: true };
    try {
      await this.runSessionEntryMutation(session, "run the initial extension command", () => this.extensionCommandExecution.run({ submission }, async () => {
        await command.handler(invocation.args, session.extensionRunner.createCommandContext());
      }));
    } finally {
      submission.active = false;
    }
  }

  /**
   * Start a *tracked* child session on behalf of a LLM. Unlike
   * {@link spawnSession}, a tracked child always runs in the parent's own
   * workspace: parent/child trees are worktree-scoped, so a child elsewhere
   * would be invisible to the parent's listing. The child records its parent
   * (so it shows in the session tree) and is registered so the parent is
   * notified when it stops working and can inspect it later.
   */
  async spawnSubsession(input: SpawnSubsessionInvocation): Promise<SpawnSubsessionResult> {
    if (this.spawnTargets === undefined) throw new Error("Spawning sessions is disabled");
    if (input.cwd !== undefined && input.cwd !== "" && !cwdPathsEqual(input.cwd, input.spawningCwd)) {
      throw subsessionCwdError(input.spawningCwd, input.cwd);
    }
    // Resolved against the parent's own cwd only: this still refuses spawning
    // from an unregistered directory, which keeps the child visible in the UI.
    const decision = await this.spawnTargets.resolveSpawnTarget(input.spawningCwd, undefined);
    if (!decision.allowed) throw spawnTargetError(decision);
    // A model spec overrides the inherited model and is resolved against the
    // parent's model runtime; only a spec resolves against the parent.
    const model = input.modelSpec === undefined
      ? input.model
      : await this.resolveSpawnModel({ id: input.parentSessionId, cwd: input.spawningCwd }, input.modelSpec);
    const created = await this.startSession(decision.cwd, {
      initialSessionState: await this.sessionStateForSpawn(input.parentSessionId, input.spawningCwd),
      ...(input.parentSessionFile === undefined ? {} : { parentSession: input.parentSessionFile }),
      ...(model === undefined ? {} : { initialModel: model }),
      ...(input.thinkingLevel === undefined ? {} : { initialThinkingLevel: input.thinkingLevel }),
      creationProvenance: "tracked-subsession",
      deferAnnouncement: true,
    });
    const modelUsed = this.active.get(created.id)?.runtime.session.model;
    const parentSessionFile = nonEmptyString(input.parentSessionFile);
    const link: TrackedSubsessionLink = {
      parentSessionId: input.parentSessionId,
      childSessionId: created.id,
      ...(created.path === "" ? {} : { childSessionFile: created.path }),
      ...(parentSessionFile === undefined ? {} : { parentSessionFile }),
      cwd: decision.cwd,
    };
    await this.registerVerifiedSubsession(link);
    this.persistSubsessionLink(link);
    this.persistSubsessionChildMarker(input.parentSessionId, created.id);
    const active = this.active.get(created.id);
    if (active === undefined) throw new Error("Tracked subsession disappeared during creation");
    // Freshly created children are known by this exact runtime/file link even
    // before Pi flushes its buffered custom entries. Reopened sessions only
    // enter this registry after reciprocal persisted provenance validation.
    this.announceCreatedSession(active, decision.cwd, input.parentSessionFile, this.subsessionLinkForActiveChild(active.runtime.session) !== undefined);
    await this.prompt(created, input.prompt);
    this.logger.info(
      { parentSessionId: input.parentSessionId, sessionId: created.id, cwd: decision.cwd, promptLength: input.prompt.length },
      "spawn_subsession started a tracked child session",
    );
    return {
      sessionId: created.id,
      cwd: decision.cwd,
      ...(modelUsed === undefined ? {} : { model: modelSpecOf(modelUsed) }),
    };
  }

  /**
   * Resolve the settings domain for a session. Pi's settings manager deep-merges
   * objects, but an `enabledModels` array in `.pi/settings.json` replaces the
   * global array, so that workspace gets its own effective scope and is not
   * affected by global picker edits.
   */
  private modelScopeContext(session: PiAgentSession): ModelScopeContext {
    const projectSettings = session.settingsManager.getProjectSettings?.() ?? {};
    if (!Object.hasOwn(projectSettings, "enabledModels")) {
      return { key: "global", source: "global", editable: true };
    }
    const workspace = canonicalizeStoredCwd(session.sessionManager.getCwd());
    return { key: `workspace:${workspace}`, source: "workspace", editable: false };
  }

  /**
   * Read the effective scope for one settings domain. Global sessions share one
   * snapshot; project-overridden sessions share a snapshot keyed by workspace.
   * Neither path enumerates or mutates other active sessions.
   */
  private async modelScopeSnapshot(session: PiAgentSession, context = this.modelScopeContext(session)): Promise<ModelScopeSnapshot> {
    const existing = this.modelScopeStates.get(context.key);
    if (existing !== undefined) return existing;
    const pending = this.modelScopeInitializations.get(context.key);
    if (pending !== undefined) return pending;
    const initialization = (async () => {
      const enabledIds = await resolveEnabledModelIds(sessionScopeSource(session));
      const snapshot: ModelScopeSnapshot = {
        enabledIds: enabledIds === null ? null : [...enabledIds],
        revision: 0,
      };
      this.modelScopeStates.set(context.key, snapshot);
      return snapshot;
    })();
    this.modelScopeInitializations.set(context.key, initialization);
    try {
      return await initialization;
    } finally {
      if (this.modelScopeInitializations.get(context.key) === initialization) this.modelScopeInitializations.delete(context.key);
    }
  }

  /**
   * Project one settings-domain scope into one SDK session only when that
   * session is used. `PiAgentSession` needs an in-memory array for cycling, but
   * that array is a cache; the keyed snapshot above is the source of truth.
   */
  private async synchronizeSessionModelScope(session: PiAgentSession, available: readonly AgentModel[]): Promise<void> {
    const context = this.modelScopeContext(session);
    const snapshot = await this.modelScopeSnapshot(session, context);
    const catalogKey = available.map(modelScopeId).join("\0");
    const cached = this.modelScopeCache.get(session);
    if (cached?.scopeKey === context.key && cached.revision === snapshot.revision && cached.catalogKey === catalogKey) return;
    session.setScopedModels(scopedModelsFromEnabledIds(available, snapshot.enabledIds, session.scopedModels));
    this.modelScopeCache.set(session, { scopeKey: context.key, revision: snapshot.revision, catalogKey });
  }

  /**
   * The models a session may pick from: its synchronized scoped set when
   * model-scoped, otherwise the runtime's available snapshot. An explicit
   * selection with no available matches stays empty despite the SDK fallback.
   * Refreshes the
   * shared runtime catalog first so callers see newly configured providers and
   * models. The refresh stays local (`allowNetwork: false`); network refreshes
   * belong to the bounded background catalog refresher, not this request path.
   */
  private async sessionModelCandidates(session: PiAgentSession): Promise<readonly AgentModel[]> {
    await session.modelRuntime.refresh({ allowNetwork: false });
    const available = session.modelRuntime.getAvailableSnapshot();
    await this.synchronizeSessionModelScope(session, available);
    const enabledIds = (await this.modelScopeSnapshot(session)).enabledIds;
    if (enabledIds !== null && !available.some((model) => enabledIds.includes(modelScopeId(model)))) return [];
    return session.scopedModels.length > 0
      ? session.scopedModels.map((scoped) => scoped.model)
      : available;
  }

  /**
   * The session machine's full available catalog with per-model enabled state,
   * ordered enabled-first for scope semantics while retaining each model's
   * natural catalog index for stable picker placement. The enabled state comes
   * from the keyed scope snapshot rather than a session-local SettingsManager.
   */
  private async enabledModelCatalog(session: PiAgentSession): Promise<SessionModelCatalogResponse> {
    await session.modelRuntime.refresh({ allowNetwork: false });
    const available = session.modelRuntime.getAvailableSnapshot();
    await this.synchronizeSessionModelScope(session, available);
    const context = this.modelScopeContext(session);
    const enabledIds = (await this.modelScopeSnapshot(session, context)).enabledIds;
    return {
      models: catalogWithEnabledFirst(available, enabledIds).map((entry) => catalogEntryToClientModel(entry, context.editable)),
      scope: enabledIds === null ? "all" : "manual",
    };
  }

  private runModelScopeMutation<T>(operation: () => Promise<T>): Promise<T> {
    const queued = this.modelScopeMutationQueue.then(operation);
    this.modelScopeMutationQueue = queued.then(() => undefined, () => undefined);
    return queued;
  }

  /** Persist one global enabled-model selection and publish its new revision. */
  private applyEnabledModelScope(
    session: PiAgentSession,
    available: readonly AgentModel[],
    enabledIds: readonly string[] | null,
  ): void {
    const persisted = persistedEnabledModelPatterns(enabledIds);
    const nextState: ModelScopeSnapshot = {
      // The explicit all-enabled intent (`null`) collapses to the omitted
      // setting; a concrete list is persisted verbatim so catalog churn cannot
      // silently widen the selection.
      enabledIds: persisted === undefined || enabledIds === null ? null : [...enabledIds],
      revision: ++this.modelScopeRevision,
    };
    session.settingsManager.setEnabledModels(persisted);
    this.modelScopeStates.set("global", nextState);
    session.setScopedModels(scopedModelsFromEnabledIds(available, nextState.enabledIds, session.scopedModels));
    this.modelScopeCache.set(session, {
      scopeKey: "global",
      revision: nextState.revision,
      catalogKey: available.map(modelScopeId).join("\0"),
    });
    this.events.publishGlobal({ type: "models.changed", revision: nextState.revision });
  }

  /**
   * Resolve a strict `provider/model-id` spec from a spawn tool against the
   * *spawning* session's model runtime, using the same candidates
   * {@link setModel} offers plus a direct runtime lookup as fallback. Unknown
   * or malformed specs throw; the agent loop turns that into an error tool
   * result the spawning agent can retry from.
   */
  private async resolveSpawnModel(spawningRef: PiSessionRef, modelSpec: string): Promise<AgentModel> {
    const session = await this.getOrOpen(spawningRef);
    const parsed = parseModelSpec(modelSpec);
    const candidates = await this.sessionModelCandidates(session);
    const model = parsed === undefined
      ? undefined
      : candidates.find((candidate) => candidate.provider === parsed.provider && candidate.id === parsed.modelId)
        ?? session.modelRuntime.getModel(parsed.provider, parsed.modelId);
    if (model === undefined) throw unknownSpawnModelError(modelSpec);
    return model;
  }

  /** Reply to a durable question entry, even after later conversation or replies. */
  async submitAsk(ref: PiSessionRef, askId: string, submission: AskUserSubmission): Promise<ClientSessionStatus> {
    await this.assertWritable(ref);
    const session = await this.getOrOpen(ref);
    this.assertTreeNavigationInactive(session, "answer questions");
    const ask = resolveAskUserRequest(await this.readableSessionBranch(ref, session), askId);
    const outcome = createAskUserOutcome(ask, submission, this.now().toISOString());
    return this.deliverAskOutcome(session, outcome);
  }

  /** Skip is also a transcript reply; it does not invalidate future answers. */
  async cancelAsk(ref: PiSessionRef, askId: string): Promise<ClientSessionStatus> {
    await this.assertWritable(ref);
    const session = await this.getOrOpen(ref);
    this.assertTreeNavigationInactive(session, "skip questions");
    const ask = resolveAskUserRequest(await this.readableSessionBranch(ref, session), askId);
    return this.deliverAskOutcome(session, createAskUserOutcome(ask, undefined, this.now().toISOString()));
  }

  private async deliverAskOutcome(session: PiAgentSession, outcome: AskUserOutcome): Promise<ClientSessionStatus> {
    // For an idle session Pi's delivery promise spans the whole agent run.
    // Acknowledge acceptance instead: message_start for this reply, or a resolved
    // delivery when Pi queues it. This is not a durable-persistence receipt.
    let accepted = false;
    let acknowledge!: () => void;
    const acceptance = new Promise<void>((resolve) => { acknowledge = resolve; });
    const unsubscribe = session.subscribe((event) => {
      if (!isRecord(event) || event["type"] !== "message_start") return;
      const message = event["message"];
      if (!isRecord(message) || message["role"] !== "custom" || message["customType"] !== ASK_USER_ANSWERS_CUSTOM_TYPE) return;
      // Pi preserves details by reference. An ask can be answered repeatedly,
      // even with identical data, so its askId alone cannot identify this send.
      if (message["details"] !== outcome) return;
      accepted = true;
      acknowledge();
    });
    // Keep entry-mutation protection for the full run, not just acknowledgment.
    const delivery = this.runSessionEntryMutation(session, "deliver answers to your questions", () => session.sendCustomMessage(
      { customType: ASK_USER_ANSWERS_CUSTOM_TYPE, content: renderAskUserAnswersText(outcome), display: true, details: outcome },
      { triggerTurn: true, deliverAs: "followUp" },
    ));
    void delivery.catch((error: unknown) => {
      if (!accepted) return; // Pre-acceptance failures still reject the request.
      const message = error instanceof Error ? error.message : String(error);
      this.publishActivity(session, { kind: "error" }, "error", message);
      this.events.publish(session.sessionId, { type: "session.error", message });
      if (this.isCurrentActiveSession(session)) this.updateSubsessionTracking(session);
    });
    try {
      await Promise.race([delivery, acceptance]);
      this.publishStatus(session);
      return this.statusFromSession(session);
    } finally {
      unsubscribe();
    }
  }

  /**
   * Record the user's answer to an open extension dialog and resolve the
   * extension's parked Promise with it. Unlike an ask, nothing is delivered to
   * the model: the waiter is extension code inside an already in-flight run
   * (or an idle handler), so no custom message and no turn are triggered.
   */
  async answerDialog(ref: PiSessionRef, dialogId: string, value: ExtensionDialogAnswer): Promise<ExtensionDialogCloseResponse> {
    await this.assertWritable(ref);
    const session = await this.sessionForStatusOrDialogClose(ref);
    const result = this.pendingExtensionDialogStore.answer(session.sessionId, dialogId, value);
    if (result.status === "stale") return { result: "stale", sessionStatus: this.statusFromSession(session) };
    const { outcome } = result;
    this.publishDialogClosed(session.sessionId, outcome);
    // `value` is what the store validated and recorded as the outcome's answer.
    this.dialogWaiters.settleWithAnswer(dialogId, value);
    this.publishStatus(session);
    return { result: "closed", outcome, sessionStatus: this.statusFromSession(session) };
  }

  /** Close an open extension dialog without an answer; the extension's wait settles with its kind's cancel value. */
  async cancelDialog(ref: PiSessionRef, dialogId: string): Promise<ExtensionDialogCloseResponse> {
    await this.assertWritable(ref);
    const session = await this.sessionForStatusOrDialogClose(ref);
    const result = this.pendingExtensionDialogStore.cancel(session.sessionId, dialogId, "cancelled");
    if (result.status === "stale") return { result: "stale", sessionStatus: this.statusFromSession(session) };
    const { outcome } = result;
    this.publishDialogClosed(session.sessionId, outcome);
    this.dialogWaiters.settleWithCancelValue(dialogId);
    this.publishStatus(session);
    return { result: "closed", outcome, sessionStatus: this.statusFromSession(session) };
  }

  /**
   * Implement one `ctx.ui.select()`/`confirm()`/`input()` call from extension
   * code: open the store record, tell the browsers, and park a Promise that
   * settles when the browser answers or cancels, the extension's own
   * `signal`/`timeout` dismisses the dialog, the daemon default timeout
   * elapses, or the runtime goes away. `store.open` validates the dialog, so a
   * malformed one rejects the extension's call rather than rendering garbage.
   * `async` so a rejected dialog becomes a rejection rather than a synchronous
   * throw from a promise-returning method.
   */
  private async openExtensionDialog(
    session: PiAgentSession,
    request: { kind: ExtensionDialogKind; title: string; message?: string | undefined; options?: string[] | undefined; placeholder?: string | undefined },
    opts: ExtensionUIDialogOptions | undefined,
    startupSignal?: AbortSignal,
  ): Promise<boolean | string | undefined> {
    const signal = opts?.signal === undefined
      ? startupSignal
      : startupSignal === undefined
        ? opts.signal
        : AbortSignal.any([opts.signal, startupSignal]);
    // A pre-aborted signal dismisses the dialog before it ever opens.
    if (signal?.aborted === true) return extensionDialogCancelValue(request.kind);
    const timeoutMs = effectiveExtensionDialogTimeoutMs(opts?.timeout, this.extensionDialogsTimeoutMs);
    const dialog = this.pendingExtensionDialogStore.open({
      sessionId: session.sessionId,
      kind: request.kind,
      title: request.title,
      ...(request.message === undefined ? {} : { message: request.message }),
      ...(request.options === undefined ? {} : { options: request.options }),
      ...(request.placeholder === undefined ? {} : { placeholder: request.placeholder }),
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
      runScoped: session.isStreaming,
    });
    this.events.publish(session.sessionId, { type: "dialog.opened", dialog });
    this.publishStatus(session);
    return this.dialogWaiters.park(dialog, {
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
      ...(signal === undefined ? {} : { signal }),
      onTrigger: (reason) => {
        if (this.closeExtensionDialogFromTrigger(session.sessionId, dialog.dialogId, reason)) this.publishStatusForSessionId(session.sessionId);
      },
    });
  }

  /**
   * Close a dialog whose wait ended without the browser (timeout, signal
   * abort, run end, runtime teardown) and settle its parked Promise. Returns
   * whether this call closed the dialog; a stale close means a browser answer
   * or an earlier trigger already settled everything.
   */
  private closeExtensionDialogFromTrigger(sessionId: string, dialogId: string, reason: ExtensionDialogCancelReason): boolean {
    const result = this.pendingExtensionDialogStore.cancel(sessionId, dialogId, reason);
    if (result.status !== "closed") return false;
    this.publishDialogClosed(sessionId, result.outcome);
    this.dialogWaiters.settleWithCancelValue(dialogId);
    return true;
  }

  /**
   * Settle the session's run-scoped dialogs as `"aborted"`. Runs at
   * abort-request time (a user abort parks the agent loop behind the dialog
   * handler, so `agent_end` would never arrive on its own) and again from
   * the `agent_end` observer as the run-crash backstop — the store makes the
   * second settlement a stale no-op. Idle-opened dialogs (a `session_start`
   * probe, say) are not run-scoped and survive, because their waiter
   * outlives the run.
   */
  private abortRunScopedExtensionDialogs(sessionId: string): void {
    let closedAny = false;
    for (const dialog of this.pendingExtensionDialogStore.pendingDialogs(sessionId)) {
      if (dialog.runScoped) closedAny = this.closeExtensionDialogFromTrigger(sessionId, dialog.dialogId, "aborted") || closedAny;
    }
    if (closedAny) this.publishStatusForSessionId(sessionId);
  }

  /**
   * Settle every dialog of the session as `"session-ended"`: the runtime
   * whose extension code is parked on them is being closed, replaced, or
   * disposed, so those Promises would otherwise never settle.
   */
  private endSessionExtensionDialogs(sessionId: string): void {
    let closedAny = false;
    for (const dialog of this.pendingExtensionDialogStore.pendingDialogs(sessionId)) {
      closedAny = this.closeExtensionDialogFromTrigger(sessionId, dialog.dialogId, "session-ended") || closedAny;
    }
    // Publishes only while the session is still (or already re-)registered as
    // active, so teardown paths stay silent and runtime replacement refreshes.
    if (closedAny) this.publishStatusForSessionId(sessionId);
  }

  private publishDialogClosed(sessionId: string, outcome: ExtensionDialogOutcome): void {
    this.events.publish(sessionId, {
      type: "dialog.closed",
      dialogId: outcome.dialogId,
      reason: outcome.reason,
      ...(outcome.answer === undefined ? {} : { answer: outcome.answer }),
    });
  }

  /**
   * Publish status for a session known only by id, as the ask tools are: they
   * run inside the session's own runtime, so the active entry is the session.
   */
  private publishStatusForSessionId(sessionId: string): void {
    const session = this.active.get(sessionId)?.runtime.session;
    if (session !== undefined) this.publishStatus(session);
  }

  /** Interrupt a direct child's current run without closing its conversation. */
  async stopSubsession(parentSessionId: string, sessionId: string, parentSessionFile?: string): Promise<SubsessionSummary> {
    const child = await this.openSubsession(parentSessionId, sessionId, parentSessionFile);
    const cwd = child.sessionManager.getCwd();
    await this.abort({ id: sessionId, cwd });
    return { sessionId, cwd, status: this.subsessionStatus(child) };
  }

  /** Start another run in a direct child's conversation, without prompt expansion. */
  async resumeSubsession(parentSessionId: string, sessionId: string, prompt?: string, parentSessionFile?: string): Promise<SubsessionSummary> {
    const child = await this.openSubsession(parentSessionId, sessionId, parentSessionFile);
    const cwd = child.sessionManager.getCwd();
    await this.assertWritable({ id: sessionId, cwd });
    this.assertTreeNavigationInactive(child, "resume a subsession");
    if (this.hasActiveWork(child)) throw new Error("Subsession is already working");
    const text = requirePromptText(prompt ?? "Continue your previous task from the current conversation and workspace state. Check any interrupted work before repeating it.");
    void this.beginPromptSubmission(child, text, undefined, [], true, false).catch(() => undefined);
    return { sessionId, cwd, status: "working" };
  }

  /** Archive a direct child using the same idle-only operation as the browser. */
  async archiveSubsession(parentSessionId: string, sessionId: string, parentSessionFile?: string): Promise<void> {
    const child = await this.openSubsession(parentSessionId, sessionId, parentSessionFile);
    await this.archive({ id: sessionId, cwd: child.sessionManager.getCwd() });
  }

  /** Send content, not control authority, within the configured machine-wide messaging scope. */
  async sendSessionMessage(input: SendSessionMessageInvocation): Promise<SendSessionMessageResult> {
    if (this.messageTargets === undefined) throw new Error("Session messaging is unavailable");
    const message = requirePromptText(input.message);
    const active = this.active.get(input.sessionId);
    const target = active === undefined
      ? (await this.sessionManager.listAll()).find((entry) => entry.id === input.sessionId)
      : { id: input.sessionId, cwd: active.runtime.cwd };
    if (target === undefined) throw new Error("Session not found");
    const decision = this.crossProjectSessionMessages
      ? { allowed: true as const, cwd: target.cwd }
      : await this.messageTargets.resolveSpawnTarget(input.sendingCwd, target.cwd);
    if (!decision.allowed) throw new Error("Session messaging is limited to sessions in the same registered project");
    const ref = { id: input.sessionId, cwd: decision.cwd };
    await this.assertWritable(ref);
    const session = await this.getOrOpen(ref, { writableOnly: true });
    // Archival may finish after preflight; getOrOpen can then open the archived transcript.
    await this.assertWritable(ref);
    // Teardown can remove the old runtime before persisting its archive record.
    // Do not yield between these admission checks and acquiring the mutation receipt below.
    if (!this.isCurrentActiveSession(session)) throw new Error("Session changed before message delivery. Retry the message.");
    this.assertSessionArchiveInactive(session.sessionId);
    if (this.isTreeExclusiveOperationActive(session)) throw new Error("Cannot receive a session message while a session lifecycle operation is active");
    this.assertTreeNavigationInactive(session, "receive a session message");
    const delivery = this.hasActiveWork(session) ? "queued" : "started";
    let agentStarted = false;
    const unsubscribe = session.subscribe((event) => {
      if (getString(event, "type") === "agent_start") agentStarted = true;
    });
    // A custom-message turn may run for minutes. Never wait for its answer in
    // the sender: reciprocal messages must not deadlock their tool calls.
    void this.runSessionEntryMutation(session, "receive a session message", async () => {
      if (session.isCompacting || session.isBashRunning) await session.waitForIdle();
      if (!this.isCurrentActiveSession(session)) throw new Error("Session was closed before message delivery");
      await session.sendCustomMessage({
        customType: "session.message",
        content: `Message from session ${input.sendingSessionId}:\n\n${message}`,
        display: true,
        details: { sendingSessionId: input.sendingSessionId, body: message },
      }, { triggerTurn: true, deliverAs: "steer" });
    }).catch((error: unknown) => {
      const detail = error instanceof Error ? error.message : String(error);
      this.logger.info({ sessionId: input.sessionId, sendingSessionId: input.sendingSessionId, error: detail }, "session message delivery failed");
      if (!this.isCurrentActiveSession(session)) return;
      this.publishActivity(session, { kind: "error" }, "error", detail);
      this.events.publish(session.sessionId, { type: "session.error", message: detail });
      if (!agentStarted && this.subsessionLinkForActiveChild(session) !== undefined) this.subsessionNotifyArmed.set(session.sessionId, true);
      this.updateSubsessionTracking(session);
      this.publishStatus(session);
    }).finally(unsubscribe);
    this.logger.info({ sendingSessionId: input.sendingSessionId, sessionId: input.sessionId, delivery }, "session message accepted");
    return { sessionId: input.sessionId, delivery };
  }

  /** Summaries of the tracked subsessions spawned by `parentSessionId`. */
  async listSubsessions(parentSessionId: string, parentSessionFile?: string): Promise<SubsessionSummary[]> {
    const parentFile = nonEmptyString(parentSessionFile);
    await this.hydrateSubsessionsForParent(parentSessionId, parentFile);
    const childIds = this.subsessionChildren.get(parentSessionId);
    if (childIds === undefined) return [];
    const authorizedChildIds = [...childIds].filter((childId) => this.subsessionLinkBelongsToParent(parentSessionId, parentFile, childId));
    return Promise.all(authorizedChildIds.map(async (childId) => ({ sessionId: childId, ...(await this.subsessionSummaryFields(childId)) })));
  }

  /** Collect unread run snapshots; the yield tool exposes only their lifecycle facts. */
  async joinSubsessions(parentSessionId: string, parentSessionFile?: string, toolCallId?: string): Promise<SubsessionJoinResult> {
    const subsessions = await this.listSubsessions(parentSessionId, parentSessionFile);
    this.reconcileSubsessionCompletions(parentSessionId, parentSessionFile);
    const completions = this.subsessionInbox(parentSessionId, parentSessionFile).pending();
    this.receiveSubsessionCompletions(parentSessionId, parentSessionFile, completions, toolCallId);
    return { subsessions, completions };
  }

  /** Status and final result of a subsession, scoped to the caller's children. */
  async checkSubsession(parentSessionId: string, sessionId: string, parentSessionFile?: string, toolCallId?: string): Promise<SubsessionCheckResult> {
    const session = await this.openSubsession(parentSessionId, sessionId, parentSessionFile);
    // Finalize the same completion even if its event/heartbeat notification has
    // not run yet. Inspection must not leave a future notice armed for this run.
    this.reconcileSubsessionCompletion(session);
    const status = this.subsessionStatus(session);
    const messages = historyMessages(session);
    const completion = this.subsessionCompletionForOutput(parentSessionId, parentSessionFile, session, messages);
    if (status !== "working" && completion !== undefined) this.receiveSubsessionCompletions(parentSessionId, parentSessionFile, [completion], toolCallId);
    return {
      sessionId,
      cwd: session.sessionManager.getCwd(),
      status,
      finalText: finalAssistantText(messages),
      messageCount: messages.length,
      ...(status === "working" || completion?.errorDetail === undefined ? {} : { errorDetail: completion.errorDetail }),
    };
  }

  /** Filtered transcript reads acknowledge only the final answer actually returned. */
  async readSubsession(parentSessionId: string, sessionId: string, query: SubsessionReadQuery, parentSessionFile?: string, toolCallId?: string): Promise<SubsessionReadResult> {
    const session = await this.openSubsession(parentSessionId, sessionId, parentSessionFile);
    this.reconcileSubsessionCompletion(session);
    const messages = historyMessages(session);
    const view = buildTranscriptView(messages, query);
    const status = this.subsessionStatus(session);
    const completion = this.subsessionCompletionForOutput(parentSessionId, parentSessionFile, session, messages);
    const errorDetail = status === "working" ? undefined : completion?.errorDetail;
    if (status !== "working" && completion !== undefined
      && (transcriptReturnsFinalOutput(messages, view, completion.finalText) || (completion.finalText === "" && errorDetail !== undefined))) {
      this.receiveSubsessionCompletions(parentSessionId, parentSessionFile, [completion], toolCallId);
    }
    return { sessionId, cwd: session.sessionManager.getCwd(), status, ...view, ...(errorDetail === undefined ? {} : { errorDetail }) };
  }

  private subsessionInbox(parentSessionId: string, parentSessionFile?: string): SubsessionCompletionInbox {
    const file = nonEmptyString(parentSessionFile) ?? nonEmptyString(this.active.get(parentSessionId)?.runtime.session.sessionFile);
    const key = subsessionHydratedParentKey(parentSessionId, file);
    let inbox = this.subsessionInboxes.get(key);
    if (inbox === undefined) {
      inbox = new SubsessionCompletionInbox();
      this.subsessionInboxes.set(key, inbox);
    }
    return inbox;
  }

  private restoreSubsessionReceipts(session: PiAgentSession, releaseClaims = true): void {
    this.subsessionInbox(session.sessionId, session.sessionFile).restoreReceipts(session.sessionManager.getBranch(), releaseClaims);
  }

  private subsessionCompletionForOutput(parentId: string, parentFile: string | undefined, child: PiAgentSession, messages: readonly unknown[]): SubsessionCompletion | undefined {
    const branch = persistedSubsessionCompletions(child.sessionManager.getBranch()).filter(({ sessionId }) => sessionId === child.sessionId);
    // A child can be rewound independently of its parent. Never acknowledge an
    // abandoned branch's newer result while returning the current branch's text.
    const completion = branch.at(-1) ?? (child.sessionManager.appendCustomEntry === undefined
      ? this.subsessionInbox(parentId, parentFile).latest(child.sessionId) : undefined);
    return completion?.finalText === finalAssistantText(messages) ? completion : undefined;
  }

  private receiveSubsessionCompletions(parentId: string, parentFile: string | undefined, completions: readonly SubsessionCompletion[], toolCallId?: string): void {
    if (completions.length === 0) return;
    const parent = this.active.get(parentId)?.runtime.session;
    if (parent === undefined || (parentFile !== undefined && !sessionFileMatches(parent, parentFile))) {
      throw new Error(`Parent session ${parentId} is not available to receive subsession results`);
    }
    const inbox = this.subsessionInbox(parentId, parentFile);
    const completionIds = completions.map(({ completionId }) => completionId).filter((id) => !inbox.hasReceived(id));
    if (completionIds.length === 0) return;
    // Persist before removing unread results. A storage failure leaves the
    // answer unread and fails the tool instead of losing the notification.
    this.assertTreeNavigationInactive(parent, "receive subsession results");
    parent.sessionManager.appendCustomEntry?.(SUBSESSION_RECEIPT_ENTRY_TYPE, { completionIds, ...(toolCallId === undefined ? {} : { toolCallId }) });
    inbox.receive(completionIds);
  }

  private reconcileSubsessionCompletions(parentId: string, parentFile?: string): void {
    for (const childId of this.subsessionChildren.get(parentId) ?? []) {
      if (!this.subsessionLinkBelongsToParent(parentId, nonEmptyString(parentFile), childId)) continue;
      const link = this.subsessionLinks.get(childId);
      const child = link === undefined ? undefined : this.activeChildForSubsessionLink(link)?.runtime.session;
      if (child !== undefined) this.reconcileSubsessionCompletion(child);
    }
  }

  private reconcileSubsessionCompletion(session: PiAgentSession): void {
    this.updateSubsessionTracking(session);
    if (!this.hasActiveWork(session) && this.subsessionNotifyArmed.get(session.sessionId) === true) {
      throw new Error(`Could not record completion of subsession ${session.sessionId}; its result remains unread. Retry after fixing session storage.`);
    }
  }

  /** Claims commit on entry_appended (boundary drafts) or message_end (idle wakes). */
  async prepareSubsessionDelivery(parentId: string, parentFile?: string): Promise<CustomMessageEntryDraft | undefined> {
    await this.hydrateSubsessionsForParent(parentId, nonEmptyString(parentFile));
    const parent = this.active.get(parentId)?.runtime.session;
    if (parent === undefined || (parentFile !== undefined && !sessionFileMatches(parent, parentFile))) return undefined;
    // Tool receipts are intents until the successful (possibly nested) result
    // is persisted. Reconcile those intents without releasing in-flight drafts.
    this.restoreSubsessionReceipts(parent, false);
    this.reconcileSubsessionCompletions(parentId, parentFile);
    const completions = this.subsessionInbox(parentId, parentFile).claim();
    if (completions.length === 0) return undefined;
    return {
      type: "custom_message", customType: SUBSESSION_NOTIFICATION_CUSTOM_TYPE, display: true,
      content: renderSubsessionCompletions(completions, this.workingSubsessionIds(parentId)),
      details: { sessionId: completions[0]?.sessionId, completionIds: completions.map(({ completionId }) => completionId) },
    };
  }

  /** Open a session after verifying it is one of the caller's tracked children. */
  private async openSubsession(parentSessionId: string, sessionId: string, parentSessionFile?: string): Promise<PiAgentSession> {
    const parentFile = nonEmptyString(parentSessionFile);
    await this.hydrateSubsessionsForParent(parentSessionId, parentFile);
    if (this.subsessionParents.get(sessionId) !== parentSessionId || !this.subsessionLinkBelongsToParent(parentSessionId, parentFile, sessionId)) {
      throw new Error(`Session ${sessionId} is not one of your subsessions`);
    }
    return this.getOrOpenTrackedSubsession(sessionId);
  }

  private subsessionLinkBelongsToParent(parentSessionId: string, parentSessionFile: string | undefined, childSessionId: string): boolean {
    const link = this.subsessionLinks.get(childSessionId);
    if (link?.parentSessionId !== parentSessionId) return false;
    return parentSessionFile === undefined || trackedLinkParentFileMatches(link, parentSessionFile);
  }

  private activeChildForSubsessionLink(link: TrackedSubsessionLink): ActiveSession<PiSessionRuntime> | undefined {
    const active = this.active.get(link.childSessionId);
    if (active === undefined) return undefined;
    return activeSessionFileMatches(active, link.childSessionFile) ? active : undefined;
  }

  private activeParentForSubsessionLink(link: TrackedSubsessionLink): ActiveSession<PiSessionRuntime> | undefined {
    const active = this.active.get(link.parentSessionId);
    if (active === undefined) return undefined;
    return activeSessionFileMatches(active, link.parentSessionFile) ? active : undefined;
  }

  private subsessionLinkForActiveChild(session: PiAgentSession): TrackedSubsessionLink | undefined {
    const childId = session.sessionId;
    const parentId = this.subsessionParents.get(childId);
    const link = this.subsessionLinks.get(childId);
    if (parentId === undefined || link?.parentSessionId !== parentId) return undefined;
    return sessionFileMatches(session, link.childSessionFile) ? link : undefined;
  }

  private async registerVerifiedSubsession(link: TrackedSubsessionLink): Promise<void> {
    const { childSessionId, parentSessionId } = link;
    const previousParentId = this.subsessionParents.get(childSessionId);
    if (previousParentId !== undefined && previousParentId !== parentSessionId) {
      const previousChildren = this.subsessionChildren.get(previousParentId);
      previousChildren?.delete(childSessionId);
      if (previousChildren?.size === 0) this.subsessionChildren.delete(previousParentId);
    }

    this.subsessionParents.set(childSessionId, parentSessionId);
    const children = this.subsessionChildren.get(parentSessionId) ?? new Set<string>();
    children.add(childSessionId);
    this.subsessionChildren.set(parentSessionId, children);

    this.subsessionLinks.set(childSessionId, link);
    if (!this.subsessionNotifyArmed.has(childSessionId)) this.subsessionNotifyArmed.set(childSessionId, false);
    const childManager = this.activeChildForSubsessionLink(link)?.runtime.session.sessionManager
      ?? (link.childSessionFile === undefined ? undefined : this.sessionManager.open(link.childSessionFile));
    if (childManager !== undefined) {
      for (const completion of persistedSubsessionCompletions(childManager.getEntries?.() ?? childManager.getBranch())) {
        if (completion.sessionId === childSessionId) this.subsessionInbox(parentSessionId, link.parentSessionFile).record(completion);
      }
    }

    const cwd = this.cwdForVerifiedSubsession(link);
    await this.publishUnreadMutations(this.unreadStore.excludeSession(childSessionId, cwd));
  }

  private cwdForVerifiedSubsession(link: TrackedSubsessionLink): string {
    const activeCwd = this.activeChildForSubsessionLink(link)?.runtime.session.sessionManager.getCwd();
    const linkedCwd = nonEmptyString(activeCwd) ?? nonEmptyString(link.cwd);
    if (linkedCwd !== undefined) return canonicalizeStoredCwd(linkedCwd);

    const childSessionFile = link.childSessionFile;
    if (childSessionFile !== undefined) {
      try {
        return canonicalizeStoredCwd(this.sessionManager.open(childSessionFile).getCwd());
      } catch (error: unknown) {
        throw new Error("Could not resolve cwd for verified tracked sub-session", { cause: error });
      }
    }
    throw new Error("Could not resolve cwd for verified tracked sub-session");
  }

  private unregisterSubsession(childSessionId: string): void {
    const parentSessionId = this.subsessionParents.get(childSessionId);
    this.subsessionParents.delete(childSessionId);
    this.subsessionLinks.delete(childSessionId);
    this.subsessionNotifyArmed.delete(childSessionId);
    for (const inbox of this.subsessionInboxes.values()) inbox.forgetChild(childSessionId);
    if (parentSessionId === undefined) return;
    const children = this.subsessionChildren.get(parentSessionId);
    children?.delete(childSessionId);
    if (children?.size === 0) this.subsessionChildren.delete(parentSessionId);
  }

  private persistSubsessionLink(link: TrackedSubsessionLink): void {
    const parent = this.activeParentForSubsessionLink(link)?.runtime.session;
    if (parent === undefined) return;
    if (parent.sessionManager.appendCustomEntry === undefined) return;
    try {
      parent.sessionManager.appendCustomEntry(SUBSESSION_LINK_CUSTOM_TYPE, persistedParentSubsessionLinkData(link));
    } catch (error: unknown) {
      this.logger.info(
        { parentSessionId: link.parentSessionId, sessionId: link.childSessionId, error: error instanceof Error ? error.message : String(error) },
        "failed to persist subsession link",
      );
    }
  }

  private persistSubsessionChildMarker(parentSessionId: string, childSessionId: string): void {
    const child = this.active.get(childSessionId)?.runtime.session;
    if (child === undefined) return;
    if (child.sessionManager.appendCustomEntry === undefined) return;
    try {
      child.sessionManager.appendCustomEntry(SUBSESSION_CHILD_LINK_CUSTOM_TYPE, persistedChildSubsessionLinkData(parentSessionId, childSessionId));
    } catch (error: unknown) {
      this.logger.info(
        { parentSessionId, sessionId: childSessionId, error: error instanceof Error ? error.message : String(error) },
        "failed to persist subsession child marker",
      );
    }
  }

  private async hydrateSubsessionsForParent(parentSessionId: string, parentSessionFile?: string): Promise<void> {
    const hydrationKey = subsessionHydratedParentKey(parentSessionId, parentSessionFile);
    if (this.subsessionHydratedParents.has(hydrationKey)) return;

    const activeParent = this.active.get(parentSessionId);
    if (activeParent !== undefined && (parentSessionFile === undefined || activeSessionFileMatches(activeParent, parentSessionFile))) {
      const activeParentFile = nonEmptyString(activeParent.runtime.session.sessionFile);
      const complete = await this.registerPersistedSubsessionLinks(
        parentSessionId,
        activeParent.runtime.session.sessionManager,
        activeParentFile,
      );
      if (complete) this.subsessionHydratedParents.add(hydrationKey);
      return;
    }

    if (parentSessionFile === undefined) return;
    if ((await readSessionHeaderSummary(parentSessionFile))?.id !== parentSessionId) return;

    let parentManager: PiSessionManager;
    try {
      parentManager = this.sessionManager.open(parentSessionFile);
    } catch {
      return;
    }
    const complete = await this.registerPersistedSubsessionLinks(parentSessionId, parentManager, parentSessionFile);
    if (complete) this.subsessionHydratedParents.add(hydrationKey);
  }

  private async registerPersistedSubsessionLinks(parentSessionId: string, parentManager: PiSessionManager, parentSessionFile: string | undefined): Promise<boolean> {
    // Parent custom links are the authoritative recovery record: verify the
    // exact live child file/header before tracking. Do not negatively cache a
    // scan while a candidate child is temporarily unavailable.
    const entries = parentManager.getEntries?.() ?? parentManager.getBranch();
    let complete = true;
    for (const entry of entries) {
      const link = parsePersistedParentSubsessionLink(entry);
      if (link?.spawnedBySessionId !== parentSessionId) continue;
      const verified = await this.verifiedSubsessionLinkFromParentLink(parentSessionId, parentSessionFile, link);
      if (verified === undefined) {
        complete = false;
        continue;
      }
      await this.registerVerifiedSubsession(verified);
    }
    return complete;
  }

  private async verifiedSubsessionLinkFromParentLink(parentSessionId: string, parentSessionFile: string | undefined, link: PersistedParentSubsessionLink): Promise<TrackedSubsessionLink | undefined> {
    if (parentSessionFile === undefined) return undefined;
    if (link.spawnedBySessionId !== parentSessionId) return undefined;
    if (!(await this.parentLinkHasValidChildTarget(parentSessionFile, link))) return undefined;
    return trackedSubsessionLinkFromParentLink(parentSessionId, link, parentSessionFile);
  }

  private async parentLinkHasValidChildTarget(parentSessionFile: string, link: PersistedParentSubsessionLink): Promise<boolean> {
    return link.spawnedSessionFile !== undefined
      && await sessionFileHeaderMatches(link.spawnedSessionFile, { sessionId: link.spawnedSessionId, parentSessionFile });
  }

  private async recoverSubsessionTrackingForOpenedSession(session: PiAgentSession): Promise<void> {
    const link = await this.verifiedSubsessionLinkFromOpenedChild(session);
    if (link === undefined) return;
    await this.registerVerifiedSubsession(link);
  }

  private verifiedSubsessionLinkFromOpenedChild(session: PiAgentSession): Promise<TrackedSubsessionLink | undefined> {
    return verifiedTrackedSubsessionLink(this.sessionManager, {
      sessionId: session.sessionId,
      sessionFile: session.sessionFile,
      sessionManager: session.sessionManager,
      cwd: session.sessionManager.getCwd(),
    });
  }

  private async getOrOpenTrackedSubsession(sessionId: string): Promise<PiAgentSession> {
    const link = this.subsessionLinks.get(sessionId);
    const sessionFile = link?.childSessionFile;
    if (link === undefined || sessionFile === undefined) throw new Error("Session not found");

    const active = this.activeChildForSubsessionLink(link);
    if (active === undefined && !(await sessionFileHeaderMatches(sessionFile, { sessionId, parentSessionFile: link.parentSessionFile }))) {
      throw new Error("Session not found");
    }
    return this.openVerifiedSubsessionRuntime(sessionId, sessionFile, active?.runtime.cwd ?? link.cwd);
  }

  private async subsessionSummaryFields(childSessionId: string): Promise<{ cwd: string; status: SubsessionStatus }> {
    const link = this.subsessionLinks.get(childSessionId);
    const active = link === undefined ? undefined : this.activeChildForSubsessionLink(link);
    if (active !== undefined) {
      return { cwd: active.runtime.cwd, status: this.subsessionStatus(active.runtime.session) };
    }
    if (link?.childSessionFile !== undefined && (await sessionFileHeaderMatches(link.childSessionFile, { sessionId: childSessionId, parentSessionFile: link.parentSessionFile }))) {
      return { cwd: link.cwd ?? "", status: "idle" };
    }
    if (link?.cwd !== undefined) return { cwd: link.cwd, status: "unknown" };
    return { cwd: "", status: "unknown" };
  }

  private subsessionStatus(session: PiAgentSession): SubsessionStatus {
    if (this.hasActiveWork(session)) return "working";
    if (this.activities.get(session.sessionId)?.phase === "error") return "error";
    return "idle";
  }

  private workingSubsessionIds(parentSessionId: string): string[] {
    const childIds = this.subsessionChildren.get(parentSessionId);
    if (childIds === undefined) return [];
    return [...childIds].filter((childId) => {
      const link = this.subsessionLinks.get(childId);
      const active = link === undefined ? undefined : this.activeChildForSubsessionLink(link);
      return active !== undefined && this.hasActiveWork(active.runtime.session);
    });
  }

  /**
   * Arm on a tracked child's agent_start, then notify the parent once it stops
   * working. Prompt failures before agent_start explicitly arm the same latch.
   * Standalone commands and compactions must not arm a completion notice.
   */
  private updateSubsessionTracking(session: PiAgentSession, agentStarted = false, agentSettled = false): void {
    const link = this.subsessionLinkForActiveChild(session);
    if (link === undefined) return;
    const childId = link.childSessionId;
    if (agentStarted) {
      this.subsessionNotifyArmed.set(childId, true);
      return;
    }
    // Native settlement is authoritative even while the host prompt Promise's
    // mutation receipt is unwinding. Capture now, before another run can start.
    if (!agentSettled && this.hasActiveWork(session)) return;
    if (this.subsessionNotifyArmed.get(childId) !== true) return;
    const activity = this.activities.get(childId);
    const messages = historyMessages(session);
    const completion: SubsessionCompletion = {
      completionId: randomUUID(), sessionId: childId, cwd: session.sessionManager.getCwd(),
      status: activity?.phase === "error" ? "error" : "idle",
      finalText: finalAssistantText(messages), messageCount: messages.length,
      ...(activity?.phase !== "error" || activity.detail === undefined ? {} : { errorDetail: activity.detail }),
    };
    try {
      session.sessionManager.appendCustomEntry?.(SUBSESSION_COMPLETION_ENTRY_TYPE, completion);
    } catch (error: unknown) {
      // Keep the latch armed so a later reconciliation can retry persistence.
      this.logSubsessionNotificationFailure(link.parentSessionId, childId, error);
      return;
    }
    this.subsessionNotifyArmed.set(childId, false);
    this.subsessionInbox(link.parentSessionId, link.parentSessionFile).record(completion);
    void this.wakeParentForSubsession(link.parentSessionId, childId);
  }

  private async getOrOpenParentForSubsession(parentSessionId: string, childSessionId: string): Promise<PiAgentSession> {
    const link = this.subsessionLinks.get(childSessionId);
    if (link?.parentSessionId !== parentSessionId) throw new Error(`Parent session ${parentSessionId} is not available for subsession notification`);

    const parentSessionFile = link.parentSessionFile;
    if (parentSessionFile === undefined) throw new Error(`Parent session ${parentSessionId} is not available for subsession notification`);
    const active = this.activeParentForSubsessionLink(link);
    if (active !== undefined) return this.openVerifiedSubsessionRuntime(parentSessionId, parentSessionFile, active.runtime.cwd);

    const header = await readSessionHeaderSummary(parentSessionFile);
    if (header?.id !== parentSessionId) {
      throw new Error(`Parent session ${parentSessionId} is not available for subsession notification`);
    }
    return this.openVerifiedSubsessionRuntime(parentSessionId, parentSessionFile, header.cwd);
  }

  private async openVerifiedSubsessionRuntime(sessionId: string, sessionFile: string, cwd?: string): Promise<PiAgentSession> {
    // Use the ordinary pending-open gate, but never substitute a copied
    // session with the same ID and workspace for the file we just verified.
    let manager: PiSessionManager | undefined;
    const open = () => manager ??= this.sessionManager.open(sessionFile);
    const active = await this.openExistingSession(sessionId, cwd ?? open().getCwd(), open, { expectedSessionFile: sessionFile });
    return active.runtime.session;
  }

  private async wakeParentForSubsession(parentId: string, childId: string): Promise<void> {
    try {
      const session = await this.getOrOpenParentForSubsession(parentId, childId);
      this.scheduleSubsessionDelivery(session);
    } catch (error: unknown) {
      this.logSubsessionNotificationFailure(parentId, childId, error);
    }
  }

  /** Busy parents receive notices at turn boundaries; idle parents need a wake. */
  private async deliverPendingSubsessionCompletions(session: PiAgentSession): Promise<void> {
    if (this.subsessionDeliveryStopped || this.hasActiveWork(session) || !this.isCurrentActiveSession(session)) return;
    // A boundary or inspection may have acknowledged the notice during backoff.
    this.restoreSubsessionReceipts(session);
    const inbox = this.subsessionInbox(session.sessionId, session.sessionFile);
    const completions = inbox.claim();
    if (completions.length === 0) return;
    const completionIds = completions.map(({ completionId }) => completionId);
    this.subsessionDeliveringParents.add(session);
    let delivered = false;
    let retryDelayMs: number | undefined;
    try {
      await this.runSessionEntryMutation(session, "deliver subsession results", () => session.sendCustomMessage(
        {
          customType: SUBSESSION_NOTIFICATION_CUSTOM_TYPE, display: true,
          content: renderSubsessionCompletions(completions, this.workingSubsessionIds(session.sessionId)),
          details: { sessionId: completions[0]?.sessionId, completionIds },
        },
        { triggerTurn: true },
      ));
      inbox.receive(completionIds);
      delivered = true;
      this.subsessionDeliveryRetries.delete(session);
    } catch (error: unknown) {
      this.logSubsessionNotificationFailure(session.sessionId, "inbox", error);
      // sendCustomMessage spans a whole agent run. Only a missing conversation
      // receipt permits a retry, never an error after the notice was inserted.
      // Treat an existing receipt conservatively even if a later write failed:
      // replaying it could duplicate a message already in the SDK's context.
      this.restoreSubsessionReceipts(session, false);
      delivered = completionIds.every((id) => inbox.hasReceived(id));
      if (delivered) this.subsessionDeliveryRetries.delete(session);
      else {
        const retries = this.subsessionDeliveryRetries.get(session) ?? 0;
        retryDelayMs = SUBSESSION_DELIVERY_RETRY_DELAYS_MS[retries];
        if (retryDelayMs !== undefined) this.subsessionDeliveryRetries.set(session, retries + 1);
      }
      if (retryDelayMs === undefined) this.publishSubsessionDeliveryFailure(session, error);
    } finally {
      inbox.release(completionIds);
      this.subsessionDeliveringParents.delete(session);
      // A different child may have finished during this attempt. That is a new
      // wake trigger even if this send failed, unlike retrying the same batch.
      if (delivered || inbox.pending().some(({ completionId }) => !completionIds.includes(completionId))) {
        this.scheduleSubsessionDelivery(session);
      } else if (retryDelayMs !== undefined) {
        this.scheduleSubsessionDelivery(session, retryDelayMs);
      }
      this.publishStatus(session);
    }
  }

  private clearSubsessionDelivery(session: PiAgentSession): void {
    const scheduled = this.subsessionDeliveryTimers.get(session);
    if (scheduled !== undefined) clearTimeout(scheduled.timer);
    this.subsessionDeliveryTimers.delete(session);
    this.subsessionDeliveryRetries.delete(session);
  }

  private publishSubsessionDeliveryFailure(session: PiAgentSession, error: unknown): void {
    if (this.subsessionDeliveryStopped || !this.isCurrentActiveSession(session)) return;
    const message = errorMessage(error);
    this.publishActivity(session, { kind: "error" }, "error", message);
    this.events.publish(session.sessionId, { type: "session.error", message });
  }

  private scheduleSubsessionDelivery(session: PiAgentSession, delayMs = 0): void {
    // A delivery spans an entire run. Its own settlement must not schedule an
    // immediate retry before its receipt and failure have been reconciled.
    if (this.subsessionDeliveryStopped || !this.isCurrentActiveSession(session) || this.subsessionDeliveringParents.has(session)) return;
    if (this.subsessionInbox(session.sessionId, session.sessionFile).pending().length === 0) {
      this.clearSubsessionDelivery(session);
      return;
    }
    const scheduled = this.subsessionDeliveryTimers.get(session);
    if (scheduled !== undefined) {
      if (delayMs > 0 || scheduled.delayMs === 0) return;
      clearTimeout(scheduled.timer); // A new lifecycle trigger need not wait for backoff.
    }
    // Settlement can precede the host prompt-mutation receipt's finally block.
    // Recheck on the next tick, closing the yield/child-completion race. Stop
    // interrupts the current run, not future child-notice delivery.
    const timer = setTimeout(() => {
      this.subsessionDeliveryTimers.delete(session);
      void this.deliverPendingSubsessionCompletions(session).catch((error: unknown) => {
        this.logSubsessionNotificationFailure(session.sessionId, "inbox", error);
        this.publishSubsessionDeliveryFailure(session, error);
      });
    }, delayMs);
    this.subsessionDeliveryTimers.set(session, { timer, delayMs });
  }

  private logSubsessionNotificationFailure(parentId: string, childId: string, error: unknown): void {
    this.logger.info(
      { parentSessionId: parentId, sessionId: childId, error: error instanceof Error ? error.message : String(error) },
      "failed to notify parent of subsession completion",
    );
  }

  private browserTranscriptMessage(session: PiAgentSession, message: unknown): unknown {
    return projectTranscriptMarkdown(message, session.extensionRunner.getMarkdownTransformers(), (error, transformerIndex) => {
      this.logger.info({ err: error, sessionId: session.sessionId, transformerIndex }, "Transcript Markdown transformer failed");
    });
  }

  async transcriptSnapshot(ref: PiSessionRef, page?: { limit?: number }): Promise<SessionTranscriptSnapshot> {
    const session = await this.getOrOpen(ref, { passiveRead: true });
    const seqBeforeRead = this.events.currentSeq(session.sessionId);
    const activeAtCapture = this.hasActiveWork(session);
    const diskBranch = activeAtCapture ? undefined : await this.readableSessionBranch(ref, session);
    // Disk reads yield, even if a whole turn starts AND ends while they run.
    // From the final runtime read through the watermark capture nothing may yield.
    const branch = diskBranch === undefined || this.hasActiveWork(session) || this.events.currentSeq(session.sessionId) !== seqBeforeRead
      ? session.sessionManager.getBranch()
      : diskBranch;
    const messages = historyMessagesFromEntries(branch);
    const userCount = messages.filter((message) => isRecord(message) && message["role"] === "user").length;
    const echoes = (this.pendingPromptEchoes.get(session) ?? []).filter((echo) => echo.userIndex >= userCount);
    messages.push(...echoes.map((echo) => echo.message));
    const messagePage = pageMessages(messages, page);
    return {
      page: { ...messagePage, messages: messagePage.messages.map((message) => this.browserTranscriptMessage(session, message)) },
      status: this.statusFromSession(session, transcriptMessageCount(branch) + echoes.length),
      seq: this.events.currentSeq(session.sessionId),
      partial: this.publishedAssistantPartials.get(session) ?? null,
    };
  }

  async messages(ref: PiSessionRef, page?: { before?: number; limit?: number }): Promise<ClientMessagePage> {
    const session = await this.getOrOpen(ref, { passiveRead: true });
    const result = pageMessages(historyMessagesFromEntries(await this.readableSessionBranch(ref, session)), page);
    return { ...result, messages: result.messages.map((message) => this.browserTranscriptMessage(session, message)) };
  }

  async media(ref: PiSessionRef, mediaId: string): Promise<SessionMedia | undefined> {
    if (!isSessionMediaId(mediaId)) throw new Error("Invalid media id");
    const index = this.events.mediaIndex;
    const session = this.activeForRef(ref)?.runtime.session ?? this.startupSessionForRef(ref);
    // Verify session/cwd ownership before consulting the session-scoped cache.
    // Cold binary reads do not construct an SDK runtime (which can migrate files).
    const archived = session === undefined ? await this.getArchived(ref) : undefined;
    const resolved = session === undefined && archived?.archivePath === undefined
      ? await this.sessionManager.resolveSessionFile(ref.cwd, ref.id)
      : undefined;
    const sessionId = session?.sessionId ?? archived?.sessionId ?? resolved?.id;
    if (sessionId === undefined || (resolved !== undefined && !cwdPathsEqual(resolved.cwd, ref.cwd))) throw new Error("Session not found");
    const scope = { id: sessionId, cwd: canonicalizeStoredCwd(session?.sessionManager.getCwd() ?? archived?.cwd ?? resolved?.cwd ?? ref.cwd) };
    const cached = index.get(scope, mediaId);
    if (cached !== undefined) return cached;
    if (session !== undefined) {
      const live = index.find(scope, mediaId, [
        session.sessionManager.getEntries?.() ?? session.sessionManager.getBranch(),
        session.messages,
        session.state.streamingMessage,
        this.publishedAssistantPartials.get(session),
        ...(this.pendingPromptEchoes.get(session) ?? []).map((echo) => echo.message),
      ]);
      if (live !== undefined) return live;
    }
    // Read disk on misses even for a cached idle runtime: other processes can
    // append images on any branch without emitting events through this daemon.
    const path = session?.sessionFile ?? session?.sessionManager.getSessionFile() ?? archived?.archivePath ?? resolved?.path
      ?? (session === undefined ? undefined : (await this.sessionManager.resolveSessionFile(ref.cwd, sessionId))?.path);
    if (path === undefined) return undefined;
    const entries = await this.sessionManager.readEntries?.(path);
    return entries === undefined ? undefined : index.find(scope, mediaId, entries);
  }

  async status(ref: PiSessionRef): Promise<ClientSessionStatus> {
    const session = await this.sessionForStatusOrDialogClose(ref);
    await this.activityMarker.refresh(session.sessionFile, this.hasActiveWork(session));
    if (this.hasActiveWork(session)) return this.statusFromSession(session);
    const branch = await this.readableSessionBranch(ref, session);
    return this.statusFromSession(session, this.snapshotMessageCount(branch));
  }

  /**
   * Join-time snapshot of the in-flight assistant stream. The `seq` watermark and
   * the partial are read together in one synchronous tick (no await between the
   * `currentSeq` read and the `state.streamingMessage` read) so a joining client
   * can seed the partial and then apply only buffered live events with
   * `seq > snapshot.seq`. The partial is browser-projected to strip thinking
   * signatures; it is `null` when no assistant message is mid-stream.
   */
  async streamSnapshot(ref: PiSessionRef): Promise<SessionStreamSnapshot> {
    const session = await this.getOrOpen(ref, { passiveRead: true });
    // Single consistent tick: capture the watermark and the partial together so
    // the seq matches the partial the client seeds against.
    const seq = this.events.currentSeq(session.sessionId);
    const streamingMessage = session.state.streamingMessage;
    const partial = streamingMessage === undefined || streamingMessage === null
      ? null
      : annotateAssistantStreamId(
        annotateAssistantThinkingLevel(projectBrowserMessage(streamingMessage), session.thinkingLevel),
        this.assistantStreamIds.get(session),
      );
    return { seq, partial };
  }

  async getSessionDefaults(ref: PiSessionRef): Promise<SessionDefaults> {
    await this.getOrOpen(ref);
    const settings = SettingsManager.create(ref.cwd, this.agentDir);
    await settings.reload();
    this.assertDefaultsSettingsHealthy(settings);
    // Do not use merged getters: workspace overrides are not global pins.
    return parseSessionDefaults(settings.getGlobalSettings());
  }

  async setSessionDefaults(ref: PiSessionRef, defaults: SessionDefaultsUpdate): Promise<SessionDefaults> {
    const update = parseSessionDefaultsUpdate({ ...defaults });
    await this.assertWritable(ref);
    const session = await this.getOrOpen(ref);
    return this.runModelScopeMutation(async () => {
      // A separate manager avoids mutating the active session's settings cache.
      const settings = SettingsManager.create(ref.cwd, this.agentDir);
      await settings.reload();
      this.assertDefaultsSettingsHealthy(settings);
      if (update.provider !== undefined && update.modelId !== undefined) {
        await session.modelRuntime.refresh({ allowNetwork: false });
        const target = `${update.provider}/${update.modelId}`;
        const enabledIds = await resolveEnabledModelIds({ settingsManager: settings, modelRuntime: session.modelRuntime, scopedModels: [] });
        if (!session.modelRuntime.getAvailableSnapshot().some((model) => modelScopeId(model) === target)) {
          throw new Error(`Model not found: ${target}`);
        }
        if (enabledIds !== null && !enabledIds.includes(target)) throw new Error(`Model is not enabled: ${target}`);
        settings.setDefaultModelAndProvider(update.provider, update.modelId);
      } else if (update.thinkingLevel !== undefined) {
        settings.setDefaultThinkingLevel(update.thinkingLevel);
      }
      await settings.flush();
      this.assertDefaultsSettingsHealthy(settings);
      return parseSessionDefaults(settings.getGlobalSettings());
    });
  }

  private assertDefaultsSettingsHealthy(settings: SettingsManager): void {
    const errors = settings.drainErrors();
    if (errors.length > 0) throw new Error(`Session defaults settings failed: ${errors.map(({ error }) => error.message).join("; ")}`);
  }

  async availableModels(ref: PiSessionRef): Promise<ClientSessionModel[]> {
    const session = await this.getOrOpen(ref);
    const models = await this.sessionModelCandidates(session);
    return models.map(modelToClientModel);
  }

  async modelCatalog(ref: PiSessionRef): Promise<SessionModelCatalogResponse> {
    const session = await this.getOrOpen(ref);
    return this.enabledModelCatalog(session);
  }

  /**
   * Add/remove one model to/from the global pi `enabledModels` scope. A
   * workspace `.pi/settings.json` override remains authoritative for that
   * workspace and is intentionally read-only in this picker.
   */
  async setModelEnabled(ref: PiSessionRef, provider: string, modelId: string, enabled: boolean): Promise<SessionModelCatalogResponse> {
    await this.assertWritable(ref);
    const session = await this.getOrOpen(ref);
    return this.runModelScopeMutation(async () => {
      const scope = this.modelScopeContext(session);
      if (scope.source !== "global") throw new Error("Model availability is controlled by this workspace's .pi/settings.json");
      this.assertTreeNavigationInactive(session, "change enabled models");
      await session.modelRuntime.refresh({ allowNetwork: false });
      const currentIds = (await this.modelScopeSnapshot(session, scope)).enabledIds;
      const available = session.modelRuntime.getAvailableSnapshot();
      const availableIds = available.map(modelScopeId);
      const targetId = `${provider}/${modelId}`;
      if (!availableIds.includes(targetId)) throw new Error(`Model not found: ${targetId}`);
      if (!enabled && session.model !== undefined && modelScopeId(session.model) === targetId) {
        throw new Error("Current model cannot be disabled");
      }
      const nextIds = applyEnabledModelToggle(currentIds, availableIds, targetId, enabled);
      this.assertTreeNavigationInactive(session, "change enabled models");
      if (nextIds !== currentIds) this.applyEnabledModelScope(session, available, nextIds);
      // Keep mode and rows together in the same canonical post-edit snapshot.
      return this.enabledModelCatalog(session);
    });
  }

  /** Atomically clear the selection, snapshot available models, or retain only the current model. */
  async setModelScope(ref: PiSessionRef, mode: SessionModelScopeMode): Promise<SessionModelCatalogResponse> {
    await this.assertWritable(ref);
    const session = await this.getOrOpen(ref);
    return this.runModelScopeMutation(async () => {
      const scope = this.modelScopeContext(session);
      if (scope.source !== "global") throw new Error("Model availability is controlled by this workspace's .pi/settings.json");
      this.assertTreeNavigationInactive(session, "change enabled models");
      await session.modelRuntime.refresh({ allowNetwork: false });
      const available = session.modelRuntime.getAvailableSnapshot();
      const availableIds = available.map(modelScopeId);
      let nextIds: readonly string[] | null = mode === "manual" ? availableIds : null;
      if (mode === "current") {
        const current = session.model;
        if (current === undefined || !availableIds.includes(modelScopeId(current))) {
          throw new Error("Current model is unavailable");
        }
        nextIds = [modelScopeId(current)];
      }
      this.assertTreeNavigationInactive(session, "change enabled models");
      this.applyEnabledModelScope(session, available, nextIds);
      return this.enabledModelCatalog(session);
    });
  }

  async setModel(ref: PiSessionRef, provider: string, modelId: string): Promise<ClientSessionStatus> {
    await this.assertWritable(ref);
    const session = await this.getOrOpen(ref);
    this.assertTreeNavigationInactive(session, "change models");
    const candidates = await this.sessionModelCandidates(session);
    this.assertTreeNavigationInactive(session, "change models");
    const model = candidates.find((candidate) => candidate.provider === provider && candidate.id === modelId)
      ?? session.modelRuntime.getModel(provider, modelId);
    if (model === undefined) throw new Error(`Model not found: ${provider}/${modelId}`);
    await this.runSessionEntryMutation(session, "change models", () => session.setModel(model));
    this.publishActivity(session, { kind: "model", value: model.id }, "idle", model.provider);
    this.publishStatus(session);
    return this.statusFromSession(session);
  }

  async cycleModel(ref: PiSessionRef, direction: "forward" | "backward"): Promise<ClientSessionStatus> {
    await this.assertWritable(ref);
    const session = await this.getOrOpen(ref);
    const result = await this.runModelScopeMutation(async () => {
      const candidates = await this.sessionModelCandidates(session);
      return this.runSessionEntryMutation(session, "change models", () => {
        if (candidates.length === 0) throw new Error("No enabled models available");
        return session.cycleModel(direction);
      });
    });
    if (result === undefined) throw new Error(session.scopedModels.length > 0 ? "Only one model in scope" : "Only one model available");
    this.publishActivity(session, { kind: "model", value: result.model.id }, "idle", result.model.provider);
    this.publishStatus(session);
    return this.statusFromSession(session);
  }

  async availableThinkingLevels(ref: PiSessionRef): Promise<ClientThinkingLevel[]> {
    const session = await this.getOrOpen(ref);
    return session.getAvailableThinkingLevels();
  }

  async setThinkingLevel(ref: PiSessionRef, level: string): Promise<ClientSessionStatus> {
    await this.assertWritable(ref);
    const session = await this.getOrOpen(ref);
    this.assertTreeNavigationInactive(session, "change the thinking level");
    // pi owns the valid set; validate against the session's live levels rather
    // than a hardcoded union so this stays correct if pi changes the set.
    const available = session.getAvailableThinkingLevels();
    const match = available.find((candidate) => candidate === level);
    if (match === undefined) throw new Error(`Invalid thinking level: ${level}`);
    session.setThinkingLevel(match);
    this.publishActivity(session, { kind: "thinking", value: session.thinkingLevel }, "idle");
    this.publishStatus(session);
    return this.statusFromSession(session);
  }

  async cycleThinkingLevel(ref: PiSessionRef): Promise<ClientSessionStatus> {
    await this.assertWritable(ref);
    const session = await this.getOrOpen(ref);
    this.assertTreeNavigationInactive(session, "change the thinking level");
    const level = session.cycleThinkingLevel();
    if (level === undefined) throw new Error("Current model does not support thinking");
    this.publishActivity(session, { kind: "thinking", value: level }, "idle");
    this.publishStatus(session);
    return this.statusFromSession(session);
  }

  /** Persist the session display name without treating it as agent activity. */
  async setSessionName(ref: PiSessionRef, value: unknown): Promise<void> {
    const name = normalizeSessionDisplayName(value);
    if (name === undefined) throw new Error("Session name cannot be empty");
    await this.assertWritable(ref);
    const session = await this.getOrOpen(ref, { writableOnly: true });
    // Recheck after opening: archival or runtime replacement can occur while awaiting admission.
    await this.assertWritable(ref);
    if (!this.isCurrentActiveSession(session)) throw new Error("Session changed before the rename. Retry the rename.");
    if (this.isTreeExclusiveOperationActive(session)) throw new Error("Cannot rename the session while a session lifecycle operation is active");
    this.assertSessionArchiveInactive(session.sessionId);
    this.mcpAuthFlows.assertSessionAvailable(session.sessionId);
    this.assertTreeNavigationInactive(session, "rename the session");
    // This append is synchronous. It needs the admission checks, not an activity
    // receipt that would manufacture an unread completion on an idle session.
    session.setSessionName(name);
    this.publishSessionName(session);
  }

  async commands(ref: PiSessionRef): Promise<ClientCommand[]> {
    const session = await this.getOrOpen(ref);
    const commands: ClientCommand[] = [...BUILTIN_COMMANDS];
    for (const command of session.extensionRunner.getRegisteredCommands()) {
      commands.push({ name: command.invocationName, ...(command.description === undefined ? {} : { description: command.description }), source: "extension" });
    }
    for (const template of session.promptTemplates) {
      commands.push({
        name: template.name,
        ...(template.description === undefined ? {} : { description: template.description }),
        ...(template.argumentHint === undefined ? {} : { argumentHint: template.argumentHint }),
        source: "prompt",
      });
    }
    for (const skill of session.resourceLoader.getSkills().skills) {
      commands.push({ name: `skill:${skill.name}`, ...(skill.description === undefined ? {} : { description: skill.description }), source: "skill" });
    }
    return commands.sort((a, b) => a.name.localeCompare(b.name));
  }

  private inheritableSessionState(manager: PiSessionManager): SessionStateData[] {
    return latestSessionStateEntries(manager.getEntries?.() ?? manager.getBranch())
      .filter((entry) => entry.inherit)
      .map(({ namespace, value, inherit }) => createSessionStateData(namespace, value, inherit));
  }

  private appendInheritedSessionState(manager: PiSessionManager, entries: readonly SessionStateData[]): void {
    if (entries.length === 0) return;
    if (manager.appendCustomEntry === undefined) throw new Error("Session manager does not support private session state");
    for (const entry of entries) manager.appendCustomEntry(SESSION_STATE_CUSTOM_TYPE, createSessionStateData(entry.namespace, entry.value, entry.inherit));
  }

  private async sessionStateForSpawn(sessionId: string, cwd: string): Promise<SessionStateData[]> {
    const active = this.active.get(sessionId)?.runtime.session;
    if (active !== undefined) {
      if (!cwdPathsEqual(active.sessionManager.getCwd(), cwd)) throw new Error("Source session belongs to another workspace");
      return this.inheritableSessionState(active.sessionManager);
    }
    const resolved = await this.sessionManager.resolveSessionFile(cwd, sessionId);
    return resolved === undefined ? [] : this.inheritableSessionState(this.sessionManager.open(resolved.path));
  }

  private assertSessionStateIdentity(ref: PiSessionRef, session: PiAgentSession): void {
    this.assertCurrentExtensionSession(session);
    if (session.sessionId !== ref.id || !cwdPathsEqual(ref.cwd, session.sessionManager.getCwd())) {
      throw new Error("Session state workspace changed; refresh and retry");
    }
  }

  /** Hosting on read lets callers subsequently connect to the native extension bus. */
  async readSessionState(ref: PiSessionRef, namespace: string, signal?: AbortSignal): Promise<SessionStateSnapshot> {
    validateSessionStateNamespace(namespace);
    signal?.throwIfAborted();
    const session = await this.getOrOpen(ref);
    signal?.throwIfAborted();
    this.assertSessionStateIdentity(ref, session);
    return readSessionState(session.sessionManager.getEntries?.() ?? session.sessionManager.getBranch(), namespace);
  }

  async writeSessionState(ref: PiSessionRef, namespace: string, input: SessionStateWrite, signal?: AbortSignal): Promise<SessionStateSnapshot> {
    const data = createSessionStateData(namespace, input.value, input.inherit);
    if (typeof input.revision !== "string" || input.revision.length > 512) throw new Error("Invalid session state revision");
    signal?.throwIfAborted();
    await this.assertWritable(ref);
    const session = await this.getOrOpen(ref);
    await this.assertWritable(ref);
    signal?.throwIfAborted();
    this.assertSessionStateIdentity(ref, session);
    if (this.isTreeExclusiveOperationActive(session)) throw new Error("Cannot change private session state while session replacement is active");
    return this.runSessionEntryMutation(session, "change private session state", () => {
      const manager = session.sessionManager;
      const current = readSessionState(manager.getEntries?.() ?? manager.getBranch(), namespace);
      if (current.revision !== input.revision) throw Object.assign(new Error("Session state changed; refresh and retry"), { code: "SESSION_STATE_CONFLICT" });
      if (manager.appendCustomEntry === undefined) throw new Error("Session manager does not support private session state");
      const revision = manager.appendCustomEntry(SESSION_STATE_CUSTOM_TYPE, data);
      return Promise.resolve({ value: data.value, revision });
    });
  }

  private async mcpAuthSession(ref: PiSessionRef): Promise<PiAgentSession> {
    await this.assertWritable(ref);
    const session = await this.getOrOpen(ref);
    await this.assertWritable(ref);
    this.assertCurrentExtensionSession(session);
    if (session.sessionId !== ref.id || !cwdPathsEqual(ref.cwd, session.sessionManager.getCwd())) throw new Error("MCP authentication session workspace changed");
    if (session.settingsManager.isProjectTrusted?.() !== true) throw new Error("MCP authentication requires a trusted workspace");
    if (!session.extensionRunner.getRegisteredCommands().some((command) => command.invocationName === "mcp" && command.sourceInfo?.path === "builtin:mcp")) {
      throw new Error("Pi's built-in MCP command is not available for this session");
    }
    if (this.hasActiveWork(session)) throw new Error("Wait for current session activity before authenticating MCP");
    return session;
  }

  private assertMcpAuthIdentity(ref: PiSessionRef, session: PiAgentSession): void {
    this.assertCurrentExtensionSession(session);
    if (session.sessionId !== ref.id || !cwdPathsEqual(ref.cwd, session.sessionManager.getCwd())) throw new Error("MCP authentication session workspace changed");
    if (session.settingsManager.isProjectTrusted?.() !== true) throw new Error("MCP authentication requires a trusted workspace");
  }

  private async discoverMcpAuthServers(ref: PiSessionRef, session: PiAgentSession): Promise<McpAuthServerOption[]> {
    return this.mcpAuthFlows.discover({
      sessionId: ref.id, identity: session,
      isCurrent: () => this.isCurrentActiveSession(session),
      run: async () => {
        // The SDK has no public MCP readiness promise. In RPC mode this supported
        // status command awaits startup without reconnecting or touching tokens.
        await session.prompt("/mcp", { expandPromptTemplates: true });
        await this.assertWritable(ref);
        this.assertMcpAuthIdentity(ref, session);
        const command = session.extensionRunner.getRegisteredCommands().find((candidate) => candidate.invocationName === "mcp" && candidate.sourceInfo?.path === "builtin:mcp");
        if (!command) throw new Error("Pi's built-in MCP command is not available for this session");
        const completions = await command.getArgumentCompletions?.("login ") ?? [];
        await this.assertWritable(ref);
        this.assertMcpAuthIdentity(ref, session);
        if (completions.length > 200) throw new Error("Too many MCP authentication servers");
        const servers: McpAuthServerOption[] = [];
        for (const item of completions) {
          const name = item.value.startsWith("login ") ? item.value.slice(6) : "";
          // Commands split on whitespace. Never forward an arbitrary suffix or
          // a name that could change the builtin command's argument structure.
          if (name.length === 0 || name.length > 256 || /\s/u.test(name) || Array.from(name).some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)) continue;
          if ((item.description?.length ?? 0) > 32 * 1024) throw new Error("MCP server description is too large");
          if (!servers.some((server) => server.name === name)) servers.push({ name, ...(item.description === undefined ? {} : { description: item.description }) });
        }
        return servers;
      },
    });
  }

  async mcpAuthServers(ref: PiSessionRef): Promise<McpAuthServersResponse> {
    const session = await this.mcpAuthSession(ref);
    if (this.hasActiveWork(session)) throw new Error("Wait for current session activity before listing MCP servers");
    return this.runSessionEntryMutation(session, "list MCP authentication servers", async () => ({ servers: await this.discoverMcpAuthServers(ref, session) }));
  }

  async startMcpAuth(ref: PiSessionRef, mode: "login" | "logout", serverName?: string): Promise<OAuthFlowState> {
    const session = await this.mcpAuthSession(ref);
    if (this.hasActiveWork(session)) throw new Error("Wait for current session activity before authenticating MCP");
    const servers = await this.runSessionEntryMutation(session, "discover MCP authentication servers", () => this.discoverMcpAuthServers(ref, session));
    if (serverName !== undefined && !servers.some((server) => server.name === serverName)) throw new Error("Unknown or ineligible MCP authentication server");
    this.assertMcpAuthIdentity(ref, session);
    if (this.hasActiveWork(session)) throw new Error("Wait for current session activity before authenticating MCP");
    return this.mcpAuthFlows.start({
      sessionId: ref.id, mode,
      identity: session,
      isCurrent: () => this.isCurrentActiveSession(session) && session.sessionId === ref.id && cwdPathsEqual(ref.cwd, session.sessionManager.getCwd()),
      // This is an awaited extension command, not a model prompt submission.
      // Avoid prompt echoes/activity and the fire-and-forget command receipt.
      run: () => this.runSessionEntryMutation(session, "authenticate MCP", async () => {
        const operation = McpAuthFlowService.current(session);
        if (!operation) throw new Error("MCP authentication session is no longer current");
        if (servers.length === 0) {
          operation.notify("No eligible MCP servers are available for this action.");
          return;
        }
        const selected = serverName ?? await operation.selectServer(servers);
        if (selected === undefined || operation.isCancelled()) return;
        await this.assertWritable(ref);
        this.assertMcpAuthIdentity(ref, session);
        const fresh = await this.discoverMcpAuthServers(ref, session);
        if (!fresh.some((server) => server.name === selected)) throw new Error("MCP authentication server is no longer eligible");
        if (operation.isCancelled()) return;
        operation.setServer(selected);
        await session.prompt(`/mcp ${mode} ${selected}`, { expandPromptTemplates: true });
      }),
    });
  }

  async prompt(ref: PiSessionRef, text: unknown, streamingBehavior?: unknown, attachments?: unknown, options?: { echoUserMessage?: boolean }): Promise<void> {
    const promptText = requirePromptText(text);
    // Command-forwarded prompts (e.g. /skill:*) are expanded by the agent, which
    // streams the canonical message back. The client doesn't render the raw
    // command text, so the server must not echo it either, or it would show up
    // as a transient line that vanishes on reload.
    const echoUserMessage = options?.echoUserMessage !== false;
    const requestedBehavior = parsePromptStreamingBehavior(streamingBehavior);
    const parsedAttachments = parsePromptAttachments(attachments, { enforceInlineSizeLimit: false });
    const images = (await attachmentsToInlineImages(parsedAttachments)).map((entry) => entry.image);
    await this.assertWritable(ref);
    const session = await this.getOrOpen(ref);
    this.assertTreeNavigationInactive(session, "send a prompt");
    const isQueued = session.isStreaming || session.isCompacting;
    const behavior = isQueued ? requestedBehavior ?? "followUp" : undefined;
    if (isQueued && images.length === 0 && this.hasQueuedMessageText(session, promptText)) {
      this.publishActivity(session, { kind: "duplicateQueuedMessage" }, "active");
      this.publishStatus(session);
      return;
    }
    if (session.isCompacting) {
      this.enqueuePromptDuringCompaction(session, promptText, behavior ?? "followUp", images, echoUserMessage);
      return;
    }
    void this.submitPrompt(session, promptText, behavior, images, echoUserMessage);
  }

  private submitPrompt(session: PiAgentSession, text: string, behavior: QueuedPromptKind | undefined, images: ImageContent[] = [], echoUserMessage = true): Promise<void> {
    return this.beginPromptSubmission(session, text, behavior, images, echoUserMessage).catch(() => undefined);
  }

  private beginPromptSubmission(session: PiAgentSession, text: string, behavior: QueuedPromptKind | undefined, images: ImageContent[] = [], echoUserMessage = true, expandPromptTemplates = true): Promise<void> {
    this.publishActivity(session, behavior === "steer" ? { kind: "steeringQueued" } : behavior === "followUp" ? { kind: "messageQueued" } : { kind: "promptAccepted" }, "active");
    const echoes = this.pendingPromptEchoes.get(session) ?? [];
    const userCount = historyMessagesFromEntries(session.sessionManager.getBranch()).filter((message) => isRecord(message) && message["role"] === "user").length;
    const echo = behavior === undefined && echoUserMessage
      ? { userIndex: Math.max(userCount, ...echoes.map((pending) => pending.userIndex + 1)), message: userMessage(text, images) }
      : undefined;
    if (echo !== undefined) {
      // SDK input hooks may await before appending the user message. Keep the
      // already-published echo visible in snapshots until that append occurs.
      this.pendingPromptEchoes.set(session, [...echoes, echo]);
      this.events.publish(session.sessionId, { type: "message.append", message: this.browserTranscriptMessage(session, echo.message) }, { id: session.sessionId, cwd: session.sessionManager.getCwd() });
    }
    const promptOptions = expandPromptTemplates ? buildPromptOptions(behavior, images) : { ...buildPromptOptions(behavior, images), expandPromptTemplates: false };
    const commandName = expandPromptTemplates && text.startsWith("/") ? text.slice(1).split(" ")[0] : undefined;
    const trackEarlyFailure = behavior === undefined
      && this.subsessionLinkForActiveChild(session) !== undefined
      && !session.extensionRunner.getRegisteredCommands().some((command) => command.invocationName === commandName);
    let agentStarted = false;
    const unsubscribe = !trackEarlyFailure ? undefined : session.subscribe((event) => {
      if (getString(event, "type") === "agent_start") agentStarted = true;
    });
    const submission: ExtensionCommandSubmission = { session, active: true };
    const isExtensionCommand = session.extensionRunner.getRegisteredCommands().some((command) => command.invocationName === commandName);
    const promptPromise = this.runSessionEntryMutation(session, "send a prompt", () => isExtensionCommand
      ? this.extensionCommandExecution.run({ submission }, () => session.prompt(text, promptOptions))
      : session.prompt(text, promptOptions)).finally(() => {
      submission.active = false;
      unsubscribe?.();
      if (echo !== undefined) {
        const remaining = (this.pendingPromptEchoes.get(session) ?? []).filter((pending) => pending !== echo);
        if (remaining.length === 0) this.pendingPromptEchoes.delete(session);
        else this.pendingPromptEchoes.set(session, remaining);
      }
    });
    void promptPromise.catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      this.publishActivity(session, { kind: "error" }, "error", message);
      this.events.publish(session.sessionId, { type: "session.error", message });
      if (this.isCurrentActiveSession(session)) {
        const link = this.subsessionLinkForActiveChild(session);
        // Model/auth validation can reject without any agent event. Wake the
        // parent, but do not re-arm a run that already emitted agent_start.
        if (trackEarlyFailure && !agentStarted && link !== undefined) this.subsessionNotifyArmed.set(link.childSessionId, true);
        this.updateSubsessionTracking(session);
      }
    });
    return promptPromise;
  }

  private async submitInitialRunPrompt(session: PiAgentSession, text: string): Promise<void> {
    let failure: Error | undefined;
    let settled = false;
    let sawInitialUserMessage = false;
    const unsubscribe = session.subscribe((event) => {
      if (settled || !isRecord(event)) return;
      if (event["type"] === "agent_settled") {
        // Freeze the initial outcome before a later user submission can change it.
        settled = true;
        return;
      }
      if (event["type"] === "auto_retry_end" && event["success"] === false && event["finalError"] === "Retry cancelled") {
        // Native Pi cancels retry sleep without an aborted assistant message.
        failure = new DOMException("Initial PI session run was aborted", "AbortError");
        return;
      }
      const message = event["message"];
      if (!isRecord(message)) return;
      if (event["type"] === "message_start" && message["role"] === "user") {
        // Pi can drain a queued user follow-up inside the same prompt promise.
        // Its outcome belongs to that later submission, not this launcher.
        if (sawInitialUserMessage) settled = true;
        sawInitialUserMessage = true;
        return;
      }
      if (event["type"] !== "message_end" || message["role"] !== "assistant") return;
      // A successful retry supersedes a transient provider failure. Pi's
      // prompt promise can fulfill even when the final assistant is an error.
      const reason = message["stopReason"];
      failure = reason === "aborted"
        ? new DOMException("Initial PI session run was aborted", "AbortError")
        : reason === "error"
          ? new Error(typeof message["errorMessage"] === "string" ? message["errorMessage"] : "Initial PI session run failed")
          : undefined;
    });
    try {
      await this.beginPromptSubmission(session, text, undefined);
      if (failure !== undefined) throw failure;
    } finally {
      unsubscribe();
    }
  }

  private enqueuePromptDuringCompaction(session: PiAgentSession, text: string, kind: QueuedPromptKind, images: ImageContent[] = [], echoUserMessage = true): void {
    const queue = this.compactionPromptQueues.get(session.sessionId) ?? [];
    queue.push({ kind, text, ...(images.length > 0 ? { images } : {}), ...(echoUserMessage ? {} : { echoUserMessage: false }) });
    this.compactionPromptQueues.set(session.sessionId, queue);
    this.publishActivity(session, { kind: "queuedDuringCompaction" }, "active");
    this.publishStatus(session);
  }

  async saveAttachments(ref: PiSessionRef, attachments: unknown, folder?: string): Promise<SavedPromptAttachment[]> {
    const parsed = parsePromptAttachments(attachments, { enforceInlineSizeLimit: false, allowFileAttachments: true });
    if (parsed.length === 0) return [];
    await this.assertWritable(ref);
    const active = await this.getActive(ref);
    const cwd = active.runtime.cwd;
    // An explicit request folder wins; the config lookup below is only the
    // fallback for folder-less calls (see workspaceAttachmentsConfig).
    const effectiveFolder = folder ?? (await this.workspaceAttachmentsConfig(cwd)).defaultFolder;
    return saveAttachmentsToWorkspace(cwd, parsed, effectiveFolder === undefined ? {} : { folder: effectiveFolder });
  }

  /**
   * Fallback attachments config for save requests that omit an explicit
   * folder: the live global config merged with the session cwd's own
   * project-local override. Unlike `workspaceEffectiveConfig` in app.ts (which
   * resolves from the owning project's path), this lookup keys off the cwd
   * itself, so for secondary (worktree) workspaces it cannot see the owning
   * project's override. The composer therefore always sends the
   * workspace-effective folder it displayed explicitly; this cwd-based
   * resolution only governs folder-less API calls.
   */
  private async workspaceAttachmentsConfig(cwd: string): Promise<PiWebAttachmentsConfig> {
    const response = this.config === undefined ? undefined : await this.config.read();
    return loadEffectiveProjectAttachmentsConfig(cwd, response?.effectiveConfig ?? {}, response?.enforcedSettings);
  }

  async shell(ref: PiSessionRef, text: string): Promise<void> {
    await this.assertWritable(ref);
    const active = await this.getActive(ref);
    const { session } = active.runtime;
    this.assertTreeNavigationInactive(session, "run a shell command");
    const isExcluded = text.startsWith("!!");
    const command = (isExcluded ? text.slice(2) : text.slice(1)).trim();
    if (!command) throw new Error("Usage: !<shell command>");
    if (session.isBashRunning) throw new Error("A bash command is already running");

    this.publishActivity(session, { kind: "runningBash" }, "active", command);
    this.events.publish(session.sessionId, { type: "shell.start", command, excludeFromContext: isExcluded });
    void this.runSessionEntryMutation(session, "run a shell command", () => session.executeBash(command, (chunk) => {
      this.events.publish(session.sessionId, { type: "shell.chunk", chunk });
      this.publishActivity(session, { kind: "runningBash" }, "active", command);
      this.publishStatus(session);
    }, { excludeFromContext: isExcluded })).then((result) => {
      this.events.publish(session.sessionId, {
        type: "shell.end",
        output: result.output,
        ...(result.exitCode === undefined ? {} : { exitCode: result.exitCode }),
        cancelled: result.cancelled,
        truncated: result.truncated,
        ...(result.fullOutputPath === undefined ? {} : { fullOutputPath: result.fullOutputPath }),
      });
      this.publishActivity(session, { kind: "bashComplete" }, result.exitCode === 0 ? "idle" : "error", command);
      this.publishStatus(session);
    }).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      this.events.publish(session.sessionId, { type: "shell.end", output: message, isError: true });
      this.events.publish(session.sessionId, { type: "session.error", message });
      this.publishActivity(session, { kind: "bashFailed" }, "error", message);
      this.publishStatus(session);
    });
  }

  async runCommand(ref: PiSessionRef, text: string): Promise<ClientCommandResult> {
    await this.assertWritable(ref);
    const active = await this.getActive(ref);
    return this.commandService.run(active.runtime.session.sessionId, text);
  }

  async respondToCommand(ref: PiSessionRef, requestId: string, value: string): Promise<ClientCommandResult> {
    await this.assertWritable(ref);
    const active = await this.getActive(ref);
    return this.commandService.respond(active.runtime.session.sessionId, requestId, value);
  }

  async navigateTree(ref: PiSessionRef, request: ClientSessionTreeNavigateRequest): Promise<ClientSessionTreeNavigateResult> {
    return this.navigateSessionTree(ref, request.targetId, request.expectedLeafId, sessionTreeNavigationOptions(request), undefined, request.retainCheckpoint);
  }

  private async navigateSessionTree(ref: PiSessionRef, targetId: string, expectedLeafId: string | null, options: PiTreeNavigationOptions, expectedSession?: PiAgentSession, retainCheckpoint = false): Promise<ClientSessionTreeNavigateResult> {
    if (targetId.trim() === "") throw new Error("Session tree target is required");
    if (this.isTreeExclusiveSessionIdentityActive(ref.id)) {
      throw new Error("Stop current session activity before navigating the session tree");
    }
    await this.assertWritable(ref);
    const session = await this.getOrOpen(ref);
    if (expectedSession !== undefined && session !== expectedSession) throw new Error("This extension command belongs to an unavailable session runtime");
    const navigateTree = session.navigateTree?.bind(session);
    if (navigateTree === undefined) throw new Error("Session tree navigation is not supported by this Pi runtime");
    if (this.hasActiveWork(session)) throw new Error("Stop current session activity before navigating the session tree");

    // Acquire synchronously after the active-work check. No leaf-producing work
    // may enter this runtime until Pi's potentially asynchronous summary settles.
    this.treeNavigations.add(session);
    try {
      const manager = session.sessionManager;
      const oldLeafId = manager.getLeafId();
      if (oldLeafId !== expectedLeafId) {
        throw new Error("The session changed since /tree was opened. Reopen /tree and try again.");
      }

      if (retainCheckpoint) targetId = messageHistoryTargetId(session.sessionManager.getBranch(), targetId);
      const checkpointTail = retainCheckpoint ? session.sessionManager.getBranch().find(
        (entry) => isRecord(entry) && entry["id"] === targetId,
      ) : undefined;
      const retainCustomMessage = isRecord(checkpointTail) && checkpointTail["type"] === "custom_message";
      if (retainCustomMessage && options.summarize === true) {
        throw new Error("Retaining a custom-message checkpoint requires navigation without a branch summary");
      }
      const activeEditableTargetParentId = retainCustomMessage ? undefined : activeEditableTreeTargetParentId(manager, targetId, oldLeafId);
      const sessionFile = manager.getSessionFile();
      const appendCheckpoint = retainCheckpoint && options.summarize !== true && sessionFile !== undefined
        ? manager.appendCustomEntry?.bind(manager) : undefined;
      let anchor: (() => void) | undefined;
      if (appendCheckpoint !== undefined && sessionFile !== undefined) {
        const changedFileMessage = "The session file changed outside PI WEB. Use Reload from disk before going back.";
        const revision = historyFileRevision(sessionFile);
        const originalEntries = manager.getEntries?.();
        const diskBranch = await this.sessionManager.readBranch?.(sessionFile);
        if (diskBranch !== undefined && entryIdOf(diskBranch.at(-1)) !== entryIdOf(originalEntries?.at(-1))) {
          throw new Error(changedFileMessage);
        }
        anchor = () => {
          const entries = manager.getEntries?.();
          if ((entryIdOf(entries?.at(-1)) ?? null) !== manager.getLeafId()) {
            // Before moving the leaf, Pi may await a hook that appends its own entries.
            if (!historyFileMatchesRuntime(sessionFile, revision, originalEntries?.length, entries)) {
              throw new Error(changedFileMessage);
            }
            appendCheckpoint("pi-web.history-checkpoint", { version: 1 });
          }
          this.unpersistedTreeBranchLeaves.delete(session);
        };
      }
      // Pi treats the current custom message as an edit, but a retained
      // checkpoint is already in context and needs no native tree event.
      if (retainCustomMessage && targetId === oldLeafId) {
        if (anchor !== undefined && this.unpersistedTreeBranchLeaves.has(session)) {
          anchor();
          this.events.publish(session.sessionId, { type: "session.tree.changed" });
        }
        return { cancelled: false };
      }
      const navigate = () => retainCustomMessage || anchor !== undefined
        ? navigateTreeWithCheckpoint(manager, () => navigateTree(targetId, options),
          retainCustomMessage ? { id: targetId, parentId: checkpointTail["parentId"] } : undefined, anchor)
        : navigateTree(targetId, options);
      this.publishActivity(session, options.summarize === true ? { kind: "summarizingBranch" } : { kind: "navigatingTree" }, "active");
      this.publishStatus(session);
      let result = await navigate();
      if (
        activeEditableTargetParentId !== undefined
        && !result.cancelled
        && result.editorText === undefined
        && result.summaryEntry === undefined
        && session.sessionManager.getLeafId() === oldLeafId
      ) {
        // Supported Pi versions can return early when the target is already the
        // leaf, before applying their user/custom-message edit semantics. Move
        // to the target's parent and delegate again so Pi still owns editor-text
        // extraction, agent-context rebuilding, and tree extension events.
        setSessionTreeLeaf(session.sessionManager, activeEditableTargetParentId);
        try {
          result = await navigate();
        } catch (error: unknown) {
          session.sessionManager.branch(targetId);
          throw error;
        }
        if (result.cancelled) session.sessionManager.branch(targetId);
      }
      if (result.cancelled) {
        if (this.isCurrentActiveSession(session)) {
          this.publishActivity(session, result.aborted === true ? { kind: "branchSummaryAborted" } : { kind: "treeNavigationCancelled" }, "idle");
        }
        return { cancelled: true, ...(result.aborted === undefined ? {} : { aborted: result.aborted }) };
      }

      const selectedLeafId = manager.getLeafId();
      if (selectedLeafId === oldLeafId && this.unpersistedTreeBranchLeaves.has(session)) {
        // A prior bare /tree selection can already be at this checkpoint.
        anchor?.();
      }
      if (result.summaryEntry !== undefined) {
        this.unpersistedTreeBranchLeaves.delete(session);
      } else if (anchor === undefined && selectedLeafId !== oldLeafId) {
        // A bare /tree selection only moves Pi's in-memory leaf.
        this.unpersistedTreeBranchLeaves.set(session, selectedLeafId);
      }

      this.setSuggestedInput(session.sessionId, result.editorText);
      this.events.publish(session.sessionId, { type: "session.tree.changed" });
      if (this.isCurrentActiveSession(session)) this.publishActivity(session, { kind: "treeNavigated" }, "idle");
      return { cancelled: false, ...(result.editorText === undefined ? {} : { editorText: result.editorText }) };
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      if (this.isCurrentActiveSession(session)) {
        this.publishActivity(session, { kind: "treeNavigationFailed" }, "error", message);
        this.events.publish(session.sessionId, { type: "session.error", message });
      }
      throw error;
    } finally {
      this.treeNavigations.delete(session);
      if (this.isCurrentActiveSession(session)) {
        this.flushDeferredTreeNavigationWork(session);
        this.reconcileRuntimeMessageCount(session);
        this.publishStatus(session);
      }
    }
  }

  /**
   * Fork the session from one entry of its tree into a new session file,
   * leaving the original session untouched. The forked runtime replaces the
   * current one, so the outcome is reported for the session the client is
   * about to join rather than the forked-from record.
   */
  async forkFromTree(ref: PiSessionRef, request: ClientSessionTreeForkRequest): Promise<ClientSessionTreeForkResult> {
    return this.forkSessionTree(ref, request);
  }

  private async forkSessionTree(ref: PiSessionRef, request: ClientSessionTreeForkRequest, options?: PiForkOptions, expectedSession?: PiAgentSession): Promise<ClientSessionTreeForkResult> {
    if (request.entryId.trim() === "") throw new Error("Session tree entry is required");
    if (this.isTreeExclusiveSessionIdentityActive(ref.id)) {
      throw new Error("Stop current session activity before forking the session tree");
    }
    await this.assertWritable(ref);
    const session = await this.getOrOpen(ref);
    if (expectedSession !== undefined && session !== expectedSession) throw new Error("This extension command belongs to an unavailable session runtime");
    if (this.hasActiveWork(session)) throw new Error("Stop current session activity before forking the session tree");
    if (session.sessionManager.getLeafId() !== request.expectedLeafId) {
      throw new Error("The session changed since /tree was opened. Reopen /tree and try again.");
    }

    this.publishActivity(session, { kind: "forking" }, "active");
    this.publishStatus(session);
    try {
      // forkEntry rechecks this same leaf after asynchronous naming and inside
      // the replacement gate, so the resolved branch cutoff cannot go stale.
      const entryId = request.retainCheckpoint === true
        ? messageHistoryTargetId(session.sessionManager.getBranch(), request.entryId)
        : request.entryId;
      const result = await this.commandService.forkEntry(session.sessionId, entryId, {
        ...options,
        expectedLeafId: request.expectedLeafId,
        expectedSession: session,
      });
      if (result.type === "unsupported") throw new Error(result.message);
      if (result.type !== "done") throw new Error("Session fork is unavailable");
      if (result.session === undefined) {
        if (this.isCurrentActiveSession(session)) {
          this.publishActivity(session, { kind: "forkCancelled" }, "idle");
          this.publishStatus(session);
        }
        return { cancelled: true };
      }

      this.setSuggestedInput(result.session.id, result.promptDraft);
      this.events.publish(session.sessionId, { type: "session.tree.changed" });
      const forkedSession = this.active.get(result.session.id)?.runtime.session;
      if (forkedSession !== undefined && this.isCurrentActiveSession(forkedSession)) {
        this.publishActivity(forkedSession, { kind: "forked" }, "idle");
        this.publishStatus(forkedSession);
      }
      if (result.session.id !== session.sessionId) this.clearSupersededSessionActivity(session);
      return {
        cancelled: false,
        session: result.session,
        ...(result.promptDraft === undefined ? {} : { promptDraft: result.promptDraft }),
      };
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      if (this.isCurrentActiveSession(session)) {
        this.publishActivity(session, { kind: "forkFailed" }, "error", message);
        this.events.publish(session.sessionId, { type: "session.error", message });
        this.publishStatus(session);
      }
      throw error;
    }
  }

  /**
   * A changed-id fork can rebind its runtime after a heartbeat published the
   * prior identity as active. Clear every observable owner before forgetting
   * that identity's local activity record.
   */
  private clearSupersededSessionActivity(session: PiAgentSession): void {
    const sessionId = session.sessionId;
    if (this.activities.get(sessionId)?.phase === "active") {
      const at = new Date().toISOString();
      const stored = { phase: "idle" as const, label: "idle", at, runtimePresentation: { kind: "idle" } as const };
      this.activities.set(sessionId, stored);
      const activity = { sessionId, ...stored };
      this.events.publish(sessionId, { type: "activity.update", activity });
      this.events.publishGlobal({ type: "activity.update", activity });
    }
    this.workspaceActivity?.removeSession(sessionId, session.sessionManager.getCwd());
    this.activities.delete(sessionId);
  }

  private async reloadSessionRuntime(session: PiAgentSession): Promise<void> {
    if (this.hasActiveWork(session)) throw new Error("Stop current session activity before reloading");
    await this.runTreeExclusiveOperation(
      [{ sessionId: session.sessionId, session }],
      "Stop current session activity before reloading",
      async () => {
        this.publishActivity(session, { kind: "reloading" }, "active");
        const priorGeneration = this.notificationGenerationBySession.get(session);
        let candidateGeneration: SessionNotificationGeneration | undefined;
        const reloadBoundary = { beforeSessionStart: false };
        try {
          await session.reload({
            beforeSessionStart: () => {
              // The SDK invalidated the old runner. Settle its dialogs before
              // replacement session_start handlers can open new ones.
              this.endSessionExtensionDialogs(session.sessionId);
              reloadBoundary.beforeSessionStart = true;
              if (priorGeneration === undefined) return;
              candidateGeneration = this.notificationStore.beginReplacement(priorGeneration, notificationIdentityForSession(session));
              this.notificationGenerationBySession.set(session, candidateGeneration);
              this.replaceSessionNotificationContext(session, candidateGeneration);
            },
          });
          if (candidateGeneration !== undefined) {
            this.publishNotificationMutations(this.notificationStore.commitReplacement(candidateGeneration));
          }
          this.publishActivity(session, { kind: "reloaded" }, "idle");
          this.publishStatus(session);
        } catch (error: unknown) {
          // Settings/resource loading can fail after SDK invalidation but
          // before the hook. Never sweep replacement session_start dialogs.
          if (!reloadBoundary.beforeSessionStart) this.endSessionExtensionDialogs(session.sessionId);
          if (candidateGeneration !== undefined) {
            this.publishNotificationMutations(this.notificationStore.abortReplacement(candidateGeneration, "candidate"));
            this.notificationGenerationBySession.set(session, candidateGeneration);
          }
          const message = error instanceof Error ? error.message : String(error);
          this.publishActivity(session, { kind: "reloadFailed" }, "error", message);
          this.events.publish(session.sessionId, { type: "session.error", message });
          this.publishStatus(session);
          throw error;
        }
      },
    );
  }

  async archive(ref: PiSessionRef): Promise<void> {
    return this.archiveSession(await this.getOrOpen(ref));
  }

  private async archiveSession(session: PiAgentSession): Promise<void> {
    if (this.hasActiveWork(session)) throw new Error("Stop current session activity before archiving");
    await this.runTreeExclusiveOperation(
      [{ sessionId: session.sessionId, session }],
      "Stop current session activity before archiving",
      async () => {
        const archiveInput = await this.archiveInputForSession(session);
        await this.closeActive(session.sessionId, { kind: "clear", reason: "archive" });
        await this.archiveStore.archive(archiveInput);
        this.workspaceActivity?.removeSession(archiveInput.sessionId, archiveInput.cwd);
        await this.forgetUnreadSessions([archiveInput]);
      },
    );
  }

  async archiveMany(refs: readonly SessionBulkMutationRef[]): Promise<SessionBulkArchiveResponse> {
    const uniqueRefs = uniqueBulkSessionRefs(refs);
    const [archivedRecords, sessionContext] = await Promise.all([
      this.archiveStore.list(),
      this.bulkSessionRefContext(uniqueRefs),
    ]);
    const failures: SessionBulkFailure[] = [];
    const alreadyArchivedSessionIds: string[] = [];
    const unreadArchivedIdentities: { sessionId: string; cwd: string }[] = [];
    const planItems: BulkArchivePlanItem[] = [];

    for (const ref of uniqueRefs) {
      const archived = findArchivedRecordForBulkRef(archivedRecords, ref);
      const sameIdListings = (sessionContext.sessionsByCwd.get(ref.cwd) ?? []).filter((session) => session.id === ref.id);
      const active = this.activeForRef(bulkRefToSessionRef(ref));
      let source: ArchiveSource;
      try {
        source = resolveArchiveSource(ref.id, sameIdListings, archived, active?.runtime.session.sessionFile);
      } catch (error: unknown) {
        failures.push({ sessionId: ref.id, error: errorMessage(error) });
        continue;
      }
      if (archived !== undefined && !source.cleanupPending) {
        this.publishNotificationMutations(this.notificationStore.clearSession(archived.sessionId, "archive"));
        alreadyArchivedSessionIds.push(archived.sessionId);
        unreadArchivedIdentities.push(archived);
        continue;
      }

      const resolvedSessionId = active?.runtime.session.sessionId ?? source.listing?.id ?? ref.id;
      if (active !== undefined && this.hasActiveWork(active.runtime.session)) {
        failures.push({ sessionId: resolvedSessionId, error: "Stop current session activity before archiving" });
        continue;
      }

      try {
        if (source.listing !== undefined) {
          planItems.push({ input: archiveInputFromListEntry(source.listing) });
        } else if (active !== undefined) {
          planItems.push({ input: archiveInputFromActiveSession(active.runtime.session) });
        } else {
          failures.push({ sessionId: ref.id, error: "Session not found" });
        }
      } catch (error: unknown) {
        failures.push({ sessionId: resolvedSessionId, error: errorMessage(error) });
      }
    }

    const execution = await this.executeArchiveBatch(planItems.map((item) => item.input));
    failures.push(...execution.failures);
    failures.push(...execution.skippedBusySessionIds.map((sessionId) => ({ sessionId, error: "Stop current session activity before archiving" })));
    const archivedSessionIds = [...alreadyArchivedSessionIds, ...execution.successes.map((input) => input.sessionId)];
    await this.forgetUnreadSessions(unreadArchivedIdentities);

    return {
      archived: true,
      archivedSessionIds: uniqueStrings(archivedSessionIds),
      failures,
      generatedAt: new Date().toISOString(),
    };
  }

  async archiveTree(ref: PiSessionRef): Promise<ClientArchiveSessionsResponse> {
    return this.archiveSessionTree(await this.getOrOpen(ref), "all-descendants");
  }

  /** Tool preflight: the caller is still running, but every descendant must be idle. */
  async checkSelfArchive(sessionId: string): Promise<void> {
    const session = this.active.get(sessionId)?.runtime.session;
    if (session === undefined) throw new Error("Session not found");
    const selection = await this.sessionArchiveTargets(session, "tracked-subsessions");
    this.assertArchiveSelectionCurrent(selection.revision);
    this.assertArchiveTargetsIdle(selection.targets.filter((target) => target.id !== sessionId));
  }

  private async sessionArchiveTargets(session: PiAgentSession, scope: "all-descendants" | "tracked-subsessions"): Promise<{ targets: WorkspaceArchiveCandidate[]; revision: number }> {
    const revision = this.sessionLifecycleRevision;
    this.assertArchiveSelectionCurrent(revision);
    const catalog = await this.workspaceArchiveCandidates(session.sessionManager.getCwd());
    this.assertArchiveSelectionCurrent(revision);
    const root = findArchiveCandidateByExactId(catalog, session.sessionId) ?? archiveCandidateFromActiveSession(session, false);
    const targets = scope === "all-descendants" ? planSessionArchiveTree(root, catalog).targets : this.trackedArchiveTargets(root, catalog);
    return { targets, revision };
  }

  private trackedArchiveTargets(root: WorkspaceArchiveCandidate, catalog: readonly WorkspaceArchiveCandidate[]): WorkspaceArchiveCandidate[] {
    // Header ancestry also includes forks. Only exact, parent-authored spawn
    // links grant cascading self-archival, including through archived parents.
    const targets: WorkspaceArchiveCandidate[] = [];
    const seen = new Set<string>();
    const visit = (parent: WorkspaceArchiveCandidate) => {
      if (seen.has(parent.id)) return;
      seen.add(parent.id);
      targets.push(parent);
      const manager = parent.activeSession?.sessionManager ?? this.sessionManager.open(parent.archivePath ?? parent.path);
      // The SDK opens a new empty session when a file has disappeared. Missing
      // or replaced transcripts must not silently turn into empty subtrees.
      if (manager.getSessionId() !== parent.id) throw new Error(`Session changed while preparing archival: ${parent.id}. Retry the request.`);
      const visitChild = (childId: string, childFile: string | undefined) => {
        const child = findArchiveCandidateByExactId(catalog, childId);
        if (child === undefined || childFile === undefined || child.cwd !== root.cwd) return;
        if (sessionPathsEqual(child.path, childFile) && child.parentSessionPath !== undefined && sessionPathsEqual(child.parentSessionPath, parent.path)) visit(child);
      };
      for (const entry of manager.getEntries?.() ?? manager.getBranch()) {
        const link = parsePersistedParentSubsessionLink(entry);
        if (link?.spawnedBySessionId === parent.id) visitChild(link.spawnedSessionId, link.spawnedSessionFile);
      }
      // Persisting a spawn link can fail after the daemon starts tracking the
      // child. That relationship still counts until the child is detached.
      for (const childId of this.subsessionChildren.get(parent.id) ?? []) {
        const link = this.subsessionLinks.get(childId);
        if (link?.parentSessionId === parent.id && (link.parentSessionFile === undefined || sessionPathsEqual(link.parentSessionFile, parent.path))) {
          visitChild(childId, link.childSessionFile);
        }
      }
    };
    visit(root);
    return targets;
  }

  private assertArchiveSelectionCurrent(revision: number): void {
    // Discovery reads active and archived catalogs separately. Reject operations
    // already in flight as well as any that start or finish during discovery:
    // a moving session can temporarily be absent from both catalog snapshots.
    if (this.treeExclusiveSessionOperationCounts.size > 0 || revision !== this.sessionLifecycleRevision) {
      throw new Error("Session lifecycle changed while preparing archival. Retry the request.");
    }
  }

  private assertArchiveTargetsIdle(targets: readonly WorkspaceArchiveCandidate[]): void {
    const busy = targets.filter((target) => {
      const session = this.active.get(target.id)?.runtime.session;
      return this.pendingSessionOpenPromises(target.id).length > 0
        || this.isTreeExclusiveSessionIdentityActive(target.id)
        || (session !== undefined && this.hasActiveWork(session));
    });
    if (busy.length > 0) throw new Error(`Wait for or stop active sessions before archiving: ${busy.map((target) => target.id).join(", ")}`);
  }

  private async archiveSessionTree(session: PiAgentSession, scope: "all-descendants" | "tracked-subsessions"): Promise<ClientArchiveSessionsResponse> {
    // Reserve the root before metadata I/O; reserve descendants synchronously
    // after discovery. Admission checks protect opens and mutation receipts
    // even after closeActive has removed their runtimes from the active map.
    this.assertSessionArchiveInactive(session.sessionId);
    this.archivingSessionIds.add(session.sessionId);
    const reserved = [session.sessionId];
    try {
      const { targets, revision } = await this.sessionArchiveTargets(session, scope);
      this.assertArchiveSelectionCurrent(revision);
      this.assertArchiveTargetsIdle(targets);
      for (const target of targets) {
        if (target.id !== session.sessionId) this.assertSessionArchiveInactive(target.id);
      }
      for (const target of targets) {
        if (target.id === session.sessionId) continue;
        this.archivingSessionIds.add(target.id);
        reserved.push(target.id);
      }
      const unarchivedTargets = targets.filter((target) => !target.archived);
      const archiveInputs = unarchivedTargets.map((target) => this.withLiveRelationship(archiveInputFromCandidate(target)));
      await this.runTreeExclusiveOperation(
        targets.map((target) => {
          const activeSession = this.active.get(target.id)?.runtime.session;
          return { sessionId: target.id, ...(activeSession === undefined ? {} : { session: activeSession }) };
        }),
        "Wait for or stop active sessions before archiving",
        async () => {
          for (const target of targets) await this.closeActive(target.id, { kind: "clear", reason: "archive" });
          const archived = await this.archiveStoreArchiveMany(archiveInputs).catch((error: unknown) => {
            throw new Error(`${errorMessage(error)}. Some sessions may already be archived; check the archive before retrying.`, { cause: error });
          });
          for (const record of archived) this.workspaceActivity?.removeSession(record.sessionId, record.cwd);
          await this.forgetUnreadSessions(targets.map((target) => ({ sessionId: target.id, cwd: target.cwd })));
        },
      );
      return {
        archived: true,
        sessionIds: archiveInputs.map((input) => input.sessionId),
        archivedCount: archiveInputs.length,
        skippedAlreadyArchivedCount: targets.length - unarchivedTargets.length,
      };
    } finally {
      for (const sessionId of reserved) this.archivingSessionIds.delete(sessionId);
    }
  }

  async restore(ref: PiSessionRef): Promise<void> {
    const archived = await this.getArchived(ref);
    if (archived === undefined) throw new Error("Session not found");
    this.assertSessionArchiveInactive(archived.sessionId);
    const active = this.activeForRef({ id: archived.sessionId, cwd: archived.cwd });
    await this.runTreeExclusiveOperation(
      [{ sessionId: archived.sessionId, ...(active === undefined ? {} : { session: active.runtime.session, runtime: active.runtime }) }],
      "Stop current session activity before restoring archived session",
      async () => {
        await this.closeActive(archived.sessionId, { kind: "clear", reason: "restore" });
        await this.archiveStore.restore(archived.sessionId);
        const restored = (await this.sessionManager.list(archived.cwd)).find((entry) => entry.id === archived.sessionId);
        this.workspaceActivity?.applySessionIntervention(archived.cwd, archived.sessionId, restored?.interventionRequired === true);
        await this.forgetUnreadSessions([archived]);
      },
    );
  }

  async deleteArchivedMany(refs: readonly SessionBulkMutationRef[]): Promise<SessionBulkDeleteArchivedResponse> {
    if (this.archiveStore.deleteArchived === undefined && this.archiveStore.deleteArchivedMany === undefined) throw new Error("Archive store does not support deletion");

    const uniqueRefs = uniqueBulkSessionRefs(refs);
    const archivedRecords = await this.archiveStore.list();
    const failures: SessionBulkFailure[] = [];
    const planItems: BulkDeletePlanItem[] = [];

    for (const ref of uniqueRefs) {
      const record = findArchivedRecordForBulkRef(archivedRecords, ref);
      if (record === undefined) {
        failures.push({ sessionId: ref.id, error: "Archived session not found" });
        continue;
      }

      const active = this.activeForRef({ id: record.sessionId, cwd: record.cwd });
      if (active !== undefined && this.hasActiveWork(active.runtime.session)) {
        failures.push({ sessionId: record.sessionId, error: "Stop current session activity before deleting archived session" });
        continue;
      }
      planItems.push({ record });
    }

    const execution = await this.executeDeleteArchivedBatch(planItems.map((item) => item.record));
    failures.push(...execution.failures);
    failures.push(...execution.skippedBusySessionIds.map((sessionId) => ({ sessionId, error: "Stop current session activity before deleting archived session" })));
    const deletedSessionIds = execution.successes.map((record) => record.sessionId);

    return {
      deleted: true,
      deletedSessionIds,
      failures,
      generatedAt: new Date().toISOString(),
    };
  }

  async reload(ref: PiSessionRef): Promise<void> {
    await this.assertWritable(ref);
    const session = await this.getOrOpen(ref);
    if (this.hasActiveWork(session)) throw new Error("Stop current session activity before reloading");

    const reopenedSession = await this.runTreeExclusiveOperation(
      [{ sessionId: session.sessionId, session }],
      "Stop current session activity before reloading",
      async () => {
        const priorGeneration = this.notificationGenerationBySession.get(session);
        const { sessionId, cwd } = notificationIdentityForSession(session);
        let candidateGeneration: SessionNotificationGeneration | undefined;
        try {
          await this.closeActive(
            sessionId,
            priorGeneration === undefined ? CLEAR_RUNTIME_NOTIFICATIONS : DEFER_RUNTIME_NOTIFICATIONS,
          );
          candidateGeneration = priorGeneration === undefined
            ? undefined
            : this.notificationStore.beginReplacement(priorGeneration, { sessionId, cwd });
          const reopened = await this.getActive(ref, candidateGeneration === undefined ? {} : { notificationGeneration: candidateGeneration });
          if (candidateGeneration !== undefined) {
            this.publishNotificationMutations(this.notificationStore.commitReplacement(candidateGeneration));
          }
          return reopened.runtime.session;
        } catch (error: unknown) {
          if (candidateGeneration !== undefined) {
            this.publishNotificationMutations(this.notificationStore.abortReplacement(candidateGeneration));
          }
          throw error;
        }
      },
    );
    this.publishStatus(reopenedSession);
  }

  async detachParent(ref: PiSessionRef): Promise<void> {
    const session = await this.getOrOpen(ref);
    const sessionFile = session.sessionFile;
    if (sessionFile === undefined || sessionFile === "") throw new Error("Session is not persisted");
    // The header rewrite must not overlap archival. Reserve the identity, which
    // archive operations refuse and which invalidates in-progress tree selection.
    const { sessionId } = session;
    this.assertSessionArchiveInactive(sessionId);
    if (this.isTreeExclusiveSessionIdentityActive(sessionId)) throw new Error("Wait for the current session lifecycle operation to finish before detaching");
    this.sessionLifecycleRevision += 1;
    this.treeExclusiveSessionOperationCounts.set(sessionId, (this.treeExclusiveSessionOperationCounts.get(sessionId) ?? 0) + 1);
    try {
      await clearParentSession(sessionFile);
      // The header rewrite keeps the inode, and whenever it leaves the file's
      // size unchanged it is invisible to the gateway's summary memo, which
      // cannot detect such rewrites from identity + size alone and would keep
      // listing the old parent link until restart.
      this.sessionManager.invalidateSessionFile(sessionFile);
      clearParentSessionHeader(session.sessionManager);
      this.unregisterSubsession(sessionId);
    } finally {
      decrementMapCount(this.treeExclusiveSessionOperationCounts, sessionId);
      this.sessionLifecycleRevision += 1;
    }
    await this.forgetUnreadSessions([{ sessionId: session.sessionId, cwd: session.sessionManager.getCwd() }]);
  }

  async mutateQueueMessage(ref: PiSessionRef, input: SessionQueueMessageMutation): Promise<ClientSessionStatus> {
    const mutation = parseQueueMessageMutation(input);
    await this.assertWritable(ref);
    const session = await this.getOrOpen(ref);
    // Compare the entire execution-order queue after all awaits, then mutate
    // synchronously so neither another request nor the agent loop can interleave.
    const current = this.queuedMessages(session);
    if (this.queueCompatibility.reason(session) !== undefined) {
      this.publishStatus(session);
      this.queueCompatibility.assertAvailable(session);
    }
    if (current.length !== mutation.expectedQueue.length || current.some((entry, index) => {
      const expected = mutation.expectedQueue[index];
      if (expected === undefined) return true;
      return entry.kind !== expected.kind || entry.text !== expected.text
        || (mutation.action === "edit" && index === mutation.index && (entry.hasAttachments === true) !== (expected.hasAttachments === true));
    })) throw new Error("Queued messages changed; refresh the queue and try again");
    if (mutation.index >= current.length) throw new Error("Invalid queue index");
    try {
      this.queueCompatibility.run(session, () => { this.applyQueueMessageMutation(session, mutation); });
    } catch (error) {
      this.publishStatus(session);
      throw error;
    }
    this.publishStatus(session);
    return this.statusFromSession(session);
  }

  private applyQueueMessageMutation(session: PiAgentSession, mutation: SessionQueueMessageMutation): void {
    const agent = mutableQueueAgent(session.agent);
    const mirrors = { steer: mutableTextMirror(session.getSteeringMessages()), followUp: mutableTextMirror(session.getFollowUpMessages()) };
    if (session.getSteeringMessages() !== mirrors.steer || session.getFollowUpMessages() !== mirrors.followUp) {
      throw new Error("SDK queue getters no longer expose stable backing arrays");
    }
    const queues = snapshotAgentQueues(agent);
    const originalQueues = { steer: [...queues.steer], followUp: [...queues.followUp] };
    const originalMirrors = { steer: [...mirrors.steer], followUp: [...mirrors.followUp] };
    interface Entry { kind: QueuedPromptKind; text: string; message?: AgentMessage; prompt?: QueuedPrompt }
    const held = this.compactionQueuedMessages(session.sessionId).map((prompt) => ({ ...prompt }));
    const entries: Entry[] = (["steer", "followUp"] as const).flatMap((kind) => [
      ...mirroredQueueEntries(queues[kind], mirrors[kind]).map((entry) => ({ ...entry, kind })),
      ...held.filter((prompt) => prompt.kind === kind).map((prompt) => ({ kind, text: prompt.text, prompt })),
    ]);
    const selected = entries[mutation.index];
    if (selected === undefined) throw new Error("Invalid queue index");
    const removed = mutation.action === "edit" ? entries.slice(mutation.index) : [selected];
    const remaining = entries.filter((entry) => !removed.includes(entry));
    for (const entry of removed) {
      if (entry.message !== undefined) {
        const queue = queues[entry.kind];
        queue.splice(queue.indexOf(entry.message), 1);
      }
      if (entry.prompt !== undefined) held.splice(held.indexOf(entry.prompt), 1);
    }
    if (mutation.action === "toggle") {
      const kind = selected.kind === "steer" ? "followUp" : "steer";
      // Destination includes held prompts: append there when necessary to keep
      // status order and eventual execution order identical.
      if (selected.prompt !== undefined) {
        selected.prompt.kind = kind;
        held.push(selected.prompt);
        remaining.push({ ...selected, kind });
      } else if (selected.message !== undefined) {
        if (held.some((prompt) => prompt.kind === kind)) {
          const prompt: QueuedPrompt = { kind, text: selected.text, message: selected.message };
          held.push(prompt);
          remaining.push({ kind, text: selected.text, prompt });
        } else {
          queues[kind].push(selected.message);
          remaining.push({ ...selected, kind });
        }
      }
    }
    try {
      agent.clearAllQueues();
      for (const message of queues.steer) agent.steer(message);
      for (const message of queues.followUp) agent.followUp(message);
      for (const kind of ["steer", "followUp"] as const) {
        mirrors[kind].splice(0, mirrors[kind].length, ...remaining.filter((entry) => entry.kind === kind && entry.message !== undefined).map((entry) => entry.text));
      }
    } catch (error) {
      // Best-effort rollback when a callable SDK method fails during replacement.
      // Restoration itself can fail after an incompatible behavioral change.
      const failures: unknown[] = [error];
      try {
        agent.clearAllQueues();
        for (const message of originalQueues.steer) agent.steer(message);
        for (const message of originalQueues.followUp) agent.followUp(message);
      } catch (restoreError) { failures.push(restoreError); }
      for (const kind of ["steer", "followUp"] as const) {
        try { mirrors[kind].splice(0, mirrors[kind].length, ...originalMirrors[kind]); }
        catch (restoreError) { failures.push(restoreError); }
      }
      throw new AggregateError(failures, "Could not replace SDK queues; attempted to restore their original contents", { cause: error });
    }
    if (held.length === 0) this.clearCompactionPromptQueue(session.sessionId);
    else this.compactionPromptQueues.set(session.sessionId, held);
  }

  async clearQueue(ref: PiSessionRef): Promise<ClientSessionStatus> {
    await this.assertWritable(ref);
    const session = await this.getOrOpen(ref);
    this.clearCompactionPromptQueue(session.sessionId);
    clearSessionQueue(session);
    this.publishStatus(session);
    return this.statusFromSession(session);
  }

  async dismissWarning(ref: PiSessionRef, dismissId: string): Promise<ClientSessionStatus> {
    const session = await this.getOrOpen(ref);
    dismissSessionWarning(session, dismissId);
    this.publishStatus(session);
    return this.statusFromSession(session);
  }

  async abort(ref: PiSessionRef): Promise<void> {
    const active = this.activeForRef(ref);
    if (active === undefined) return;
    const sessionId = active.runtime.session.sessionId;
    this.selfArchiveRequests.delete(active.runtime.session);
    this.clearCompactionPromptQueue(sessionId);
    clearSessionQueue(active.runtime.session);
    // Settle run-scoped dialogs now, at abort-request time: pi's agent loop
    // waits for a parked `tool_call` dialog handler before it can emit
    // `agent_end`, so leaving settlement to the `agent_end` observer would
    // strand the dialog until its timeout. Settling before the runtime abort
    // also means a failing or hung abort cannot strand the parked waiter.
    this.abortRunScopedExtensionDialogs(sessionId);
    try {
      await this.abortSessionOperations(active.runtime.session);
      this.publishActivity(active.runtime.session, { kind: "stopped" }, "idle");
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.publishActivity(active.runtime.session, { kind: "stopFailed" }, "error", message);
      throw error;
    } finally {
      this.publishStatus(active.runtime.session);
    }
  }

  async stop(ref: PiSessionRef): Promise<void> {
    const active = this.activeForRef(ref);
    if (active !== undefined) {
      await this.closeActive(active.runtime.session.sessionId);
      return;
    }
    // A session whose open is parked (e.g. on a session_start dialog) is not
    // active yet; close it through the same path so stopping cannot block
    // behind the dialog timeout.
    const startup = this.startupSessionForRef(ref);
    if (startup !== undefined) {
      await this.closeActive(startup.sessionId);
      return;
    }
    this.publishNotificationMutations(this.notificationStore.clearSessionIdentity(ref.id, canonicalizeStoredCwd(ref.cwd), "runtime-close"));
  }

  private async bulkSessionRefContext(refs: readonly SessionBulkMutationRef[]): Promise<BulkSessionRefContext> {
    const cwdSet = new Set<string>();
    for (const ref of refs) cwdSet.add(ref.cwd);
    return { sessionsByCwd: await this.listSessionsByCwd([...cwdSet]) };
  }

  private async listSessionsByCwd(cwds: readonly string[]): Promise<Map<string, PiSessionListEntry[]>> {
    const uniqueCwds = uniqueStrings(cwds);
    const entries = await Promise.all(uniqueCwds.map(async (cwd) => [cwd, await this.sessionManager.list(cwd)] as const));
    return new Map(entries);
  }

  /** Capture verified runtime-only links before closing the sessions being archived. */
  private withLiveRelationship(input: ArchiveSessionInput): ArchiveSessionInput {
    const session = this.activeForRef({ id: input.sessionId, cwd: input.cwd })?.runtime.session;
    if (session === undefined || !sessionFileMatches(session, input.path)) return input;
    const link = this.subsessionLinkForActiveChild(session);
    if (link === undefined) return input;
    const parentSessionPath = input.parentSessionPath ?? link.parentSessionFile;
    return { ...input, agentSubsession: true, ...(parentSessionPath === undefined ? {} : { parentSessionPath }) };
  }

  private executeArchiveBatch(inputs: readonly ArchiveSessionInput[]): Promise<SessionBatchExecutionResult<ArchiveSessionInput>> {
    const candidates = inputs.map((input) => this.withLiveRelationship(input));
    return this.executeSessionLifecycleBatch(candidates, "archive", async (ready) =>
      (await this.archiveStoreArchiveMany(ready)).map((record) => record.sessionId));
  }

  private executeDeleteArchivedBatch(records: readonly ArchivedSessionRecord[]): Promise<SessionBatchExecutionResult<ArchivedSessionRecord>> {
    return this.executeSessionLifecycleBatch(records, "delete", (ready) =>
      this.archiveStoreDeleteArchivedMany(ready.map((record) => record.sessionId)));
  }

  private async executeSessionLifecycleBatch<T extends { sessionId: string; cwd: string }>(
    items: readonly T[],
    reason: "archive" | "delete",
    persist: (ready: readonly T[]) => Promise<string[]>,
  ): Promise<SessionBatchExecutionResult<T>> {
    const result: SessionBatchExecutionResult<T> = { successes: [], failures: [], skippedBusySessionIds: [] };
    const targets: TreeExclusiveOperationTarget[] = [];
    const idleItems: T[] = [];
    // Check and reserve synchronously before any teardown can yield. Identity
    // reservations also protect unloaded sessions for the full persistence span.
    for (const item of items) {
      const active = this.activeForRef({ id: item.sessionId, cwd: item.cwd });
      if (this.isTreeExclusiveSessionIdentityActive(item.sessionId)
        || (active !== undefined && this.hasActiveWork(active.runtime.session))) {
        result.skippedBusySessionIds.push(item.sessionId);
        continue;
      }
      idleItems.push(item);
      targets.push({ sessionId: item.sessionId, ...(active === undefined ? {} : { session: active.runtime.session, runtime: active.runtime }) });
    }
    await this.runTreeExclusiveOperation(targets, "Stop current session activity before changing session lifecycle", async () => {
      const ready: T[] = [];
      for (const item of idleItems) {
        try {
          await this.closeActive(item.sessionId, { kind: "clear", reason });
          ready.push(item);
        } catch (error: unknown) {
          result.failures.push({ sessionId: item.sessionId, error: errorMessage(error) });
        }
      }
      try {
        const persistedIds = await persist(ready);
        const readyById = new Map(ready.map((item) => [item.sessionId, item]));
        result.successes = persistedIds.flatMap((sessionId) => {
          const item = readyById.get(sessionId);
          return item === undefined ? [] : [item];
        });
      } catch (error: unknown) {
        for (const item of ready) result.failures.push({ sessionId: item.sessionId, error: errorMessage(error) });
      }
      for (const item of result.successes) this.workspaceActivity?.removeSession(item.sessionId, item.cwd);
      await this.forgetUnreadSessions(result.successes);
    });
    return result;
  }

  private async archiveStoreArchiveMany(inputs: readonly ArchiveSessionInput[]): Promise<ArchivedSessionRecord[]> {
    if (inputs.length === 0) return [];
    // Work from the bottom of the activity-ordered list, using metadata already loaded.
    const oldestFirst = [...inputs].sort((a, b) => Date.parse(a.modified) - Date.parse(b.modified));
    if (this.archiveStore.archiveMany !== undefined) return this.archiveStore.archiveMany(oldestFirst);
    const records: ArchivedSessionRecord[] = [];
    for (const input of oldestFirst) records.push(await this.archiveStore.archive(input));
    return records;
  }

  private async archiveStoreDeleteArchivedMany(sessionIds: readonly string[]): Promise<string[]> {
    if (sessionIds.length === 0) return [];
    if (this.archiveStore.deleteArchivedMany !== undefined) return this.archiveStore.deleteArchivedMany(sessionIds);
    if (this.archiveStore.deleteArchived === undefined) throw new Error("Archive store does not support deletion");
    for (const sessionId of sessionIds) await this.archiveStore.deleteArchived(sessionId);
    return [...sessionIds];
  }

  private async cleanupPlan(request: NormalizedSessionCleanupRequest) {
    if (request.skipPinned === true && this.sessionPins === undefined) throw new Error("Authoritative session pin store is unavailable");
    const excludedPinnedSessionIds = request.skipPinned === true ? await this.sessionPins?.pinnedSessionIds() : undefined;
    const [sessions, archivedRecords] = await Promise.all([this.sessionManager.listAll(), this.archiveStore.list()]);
    return planSessionCleanup({
      sessions,
      archivedRecords,
      activeSessions: this.cleanupActiveSessionStatuses(),
      thresholds: request.thresholds,
      ...(excludedPinnedSessionIds === undefined ? {} : { excludedPinnedSessionIds }),
      ...(request.projectCwds === undefined ? {} : { projectCwds: request.projectCwds }),
      now: this.now(),
    });
  }

  private cleanupActiveSessionStatuses(): { sessionId: string; hasActiveWork: boolean }[] {
    return [...new Set(this.active.values())].map((active) => ({
      sessionId: active.runtime.session.sessionId,
      hasActiveWork: this.hasActiveWork(active.runtime.session),
    }));
  }

  private reconcilableSessionIds(cwd: string, listedSessionIds: string[], archivedById: Map<string, ArchivedSessionRecord>): string[] {
    const sessionIds = new Set(listedSessionIds);
    for (const active of new Set(this.active.values())) {
      const session = active.runtime.session;
      if (session.sessionManager.getCwd() === cwd && !archivedById.has(session.sessionId)) sessionIds.add(session.sessionId);
    }
    return [...sessionIds];
  }

  private async archiveInputForSession(session: PiAgentSession): Promise<ArchiveSessionInput> {
    const cwd = session.sessionManager.getCwd();
    const sessionFile = session.sessionFile;
    if (sessionFile === undefined || sessionFile === "") throw new Error("Session is not persisted");
    const [sessions, archived] = await Promise.all([this.sessionManager.list(cwd), this.archiveStore.get(session.sessionId)]);
    const sameIdListings = sessions.filter((candidate) => candidate.id === session.sessionId);
    const { listing } = resolveArchiveSource(session.sessionId, sameIdListings, archived, sessionFile);
    return this.withLiveRelationship(listing === undefined ? archiveInputFromActiveSession(session) : archiveInputFromListEntry(listing));
  }

  private async workspaceArchiveCandidates(cwd: string): Promise<WorkspaceArchiveCandidate[]> {
    const [sessions, archivedRecords] = await Promise.all([this.sessionManager.list(cwd), this.archiveStore.list()]);
    const candidates = new Map<string, WorkspaceArchiveCandidate>();
    const archivedById = new Map<string, ArchivedSessionRecord>();

    for (const record of archivedRecords) {
      if (record.cwd === cwd) archivedById.set(record.sessionId, record);
    }

    const activeSessions = [...new Set(this.active.values())].map((active) => active.runtime.session)
      .filter((session) => session.sessionManager.getCwd() === cwd);
    const runtimeFiles = new Map(activeSessions.map((session) => [session.sessionId, session.sessionFile]));
    const listingsById = new Map<string, PiSessionListEntry[]>();
    for (const session of sessions) listingsById.set(session.id, [...listingsById.get(session.id) ?? [], session]);

    // Tree selection follows parent paths across the workspace, so every
    // listed ID is resolved: a duplicate anywhere stops it rather than
    // choosing a copy.
    for (const [sessionId, listings] of listingsById) {
      const archived = archivedById.get(sessionId);
      const { listing, cleanupPending } = resolveArchiveSource(sessionId, listings, archived, runtimeFiles.get(sessionId));
      if (listing === undefined) continue;
      if (archived === undefined || cleanupPending) candidates.set(sessionId, archiveCandidateFromListEntry(listing));
      else {
        const candidate = archiveCandidateFromArchivedRecord(archived, listing);
        if (candidate !== undefined) candidates.set(candidate.id, candidate);
      }
    }

    for (const record of archivedById.values()) {
      if (candidates.has(record.sessionId)) continue;
      const candidate = archiveCandidateFromArchivedRecord(record, undefined);
      if (candidate !== undefined) candidates.set(candidate.id, candidate);
    }

    for (const session of activeSessions) {
      const existing = candidates.get(session.sessionId);
      if (existing?.archived ?? archivedById.has(session.sessionId)) continue;
      candidates.set(session.sessionId, { ...(existing ?? archiveCandidateFromActiveSession(session, false)), activeSession: session });
    }

    return [...candidates.values()];
  }

  private async listSessionNames(cwd: string): Promise<string[]> {
    const [sessions, archivedRecords] = await Promise.all([this.sessionManager.list(cwd), this.archiveStore.list()]);
    const names = new Set<string>();
    for (const session of sessions) addSessionName(names, session.name);
    for (const record of archivedRecords) {
      if (record.cwd === cwd) addSessionName(names, record.name);
    }
    for (const active of new Set(this.active.values())) {
      const session = active.runtime.session;
      if (session.sessionManager.getCwd() === cwd) addSessionName(names, session.sessionName);
    }
    return [...names];
  }

  private async closeActive(sessionId: string, notificationPolicy: NotificationClosePolicy = CLEAR_RUNTIME_NOTIFICATIONS): Promise<void> {
    const eviction = this.idleEvictions.get(sessionId);
    if (eviction !== undefined) await eviction;
    // A session whose open is parked on a `session_start` dialog holds its
    // pending open until the dialog settles; settle it first so closing cannot
    // block behind the dialog timeout (which `0` makes infinite).
    if (this.startupSessions.has(sessionId)) this.endSessionExtensionDialogs(sessionId);
    const pendingOpens = this.pendingSessionOpenPromises(sessionId);
    if (pendingOpens.length > 0) await Promise.allSettled(pendingOpens);
    await this.disposeActiveRuntime(sessionId, notificationPolicy);
  }

  private async disposeActiveRuntime(sessionId: string, notificationPolicy: NotificationClosePolicy): Promise<void> {
    const active = this.active.get(sessionId);
    this.suggestedInputs.delete(sessionId);
    if (notificationPolicy.kind === "clear") {
      const generation = active === undefined ? undefined : this.notificationGenerationBySession.get(active.runtime.session);
      const mutations = generation === undefined
        ? this.notificationStore.clearSession(sessionId, notificationPolicy.reason)
        : this.notificationStore.clearGeneration(generation, notificationPolicy.reason);
      this.publishNotificationMutations(mutations);
    }
    if (!active) return;
    this.forgetUnreadActivity(active.runtime.session);
    // Extension dialog waiters are parked Promises inside the dying runtime:
    // settle them rather than dropping them.
    this.endSessionExtensionDialogs(sessionId);
    this.mcpAuthFlows.cancelSession(sessionId);
    this.active.delete(sessionId);
    this.events.mediaIndex.forgetSession({ id: sessionId, cwd: active.runtime.session.sessionManager.getCwd() });
    this.activities.delete(sessionId);
    const session = active.runtime.session;
    const cwd = session.sessionManager.getCwd();
    this.workspaceActivity?.removeSession(sessionId, cwd);
    // Closing a runtime ends work and dialogs, not persisted execution state.
    // Successful archive/delete paths remove this cold-session record afterward.
    if (sessionFileExists(session.sessionFile) && this.interventionRequired(session)) {
      this.workspaceActivity?.applySessionIntervention(cwd, sessionId, true);
    }
    this.clearAuthLossWarningsForSession(sessionId);
    this.clearCompactionPromptQueue(sessionId);
    // Disarm subsession notification before teardown so the abort below cannot
    // emit a "stopped working" event that notifies the parent (e.g. on archive).
    // The parent/children link is kept so the parent can still see the child.
    if (this.subsessionLinkForActiveChild(active.runtime.session) !== undefined) this.subsessionNotifyArmed.delete(sessionId);
    clearSessionQueue(active.runtime.session);
    active.unsubscribe();
    active.runtime.setRebindSession(undefined);
    try {
      await this.abortSessionOperations(active.runtime.session);
    } finally {
      try {
        await this.activityMarker.release(active.runtime.session.sessionFile);
      } finally {
        await active.runtime.dispose();
      }
    }
  }

  private async abortSessionOperations(session: PiAgentSession): Promise<void> {
    let branchSummaryAbortFailed = false;
    let branchSummaryAbortError: unknown;
    try {
      session.abortBranchSummary?.();
    } catch (error: unknown) {
      branchSummaryAbortFailed = true;
      branchSummaryAbortError = error;
    }

    try {
      await session.abort();
    } catch (abortError: unknown) {
      if (branchSummaryAbortFailed) {
        throw new AggregateError([branchSummaryAbortError, abortError], "Failed to abort session operations", { cause: abortError });
      }
      throw abortError;
    }
    if (branchSummaryAbortFailed) throw branchSummaryAbortError;
  }

  private async assertWritable(ref: PiSessionRef): Promise<void> {
    if (await this.getArchived(ref) !== undefined) throw new Error("Archived sessions are read-only. Restore the session to continue.");
    this.mcpAuthFlows.assertSessionAvailable(ref.id);
  }

  private async getOrOpen(ref: PiSessionRef, options: SessionOpenOptions = {}): Promise<PiAgentSession> {
    return (await this.getActive(ref, options)).runtime.session;
  }

  /**
   * An idle runtime is only Pi Web's cached control view. Another Pi process may
   * keep appending to the same JSONL file, so transcript reads must open a fresh
   * read-only snapshot rather than serving that cached branch forever. Active
   * runtimes remain authoritative and are never replaced, reloaded, or aborted.
   */
  private async readableSessionBranch(ref: PiSessionRef, session: PiAgentSession): Promise<unknown[]> {
    if (this.hasActiveWork(session) || this.sessionManager.readBranch === undefined) return session.sessionManager.getBranch();
    const sessionFile = session.sessionFile ?? session.sessionManager.getSessionFile();
    const resolvedPath = sessionFile === undefined ? await this.idleSessionFilePath(ref, session) : undefined;
    if (this.hasActiveWork(session)) return session.sessionManager.getBranch();
    const path = sessionFile ?? resolvedPath;
    if (path === undefined) return session.sessionManager.getBranch();
    const snapshot = await this.sessionManager.readBranch(path);
    // No snapshot exists when the transcript file is absent (a session known
    // by path but never persisted, or externally removed): the runtime branch
    // is the only readable branch then.
    if (snapshot === undefined) return session.sessionManager.getBranch();
    // Reading also yields. A prompt that started meanwhile must still win over
    // the completed disk snapshot and its potentially older event watermark.
    if (this.hasActiveWork(session)) return session.sessionManager.getBranch();
    const selectedLeafId = this.unpersistedTreeBranchLeaves.get(session);
    if (selectedLeafId !== undefined) {
      const runtimeLeafId = session.sessionManager.getLeafId();
      const selectedBranchIsAnchored = runtimeLeafId !== null
        && runtimeLeafId !== selectedLeafId
        && transcriptBranchIncludesEntry(snapshot, runtimeLeafId);
      if (!selectedBranchIsAnchored) return session.sessionManager.getBranch();
      // A later runtime append now anchors the live selection in this persisted
      // branch. Resume ordinary idle snapshots, including external descendants.
      this.unpersistedTreeBranchLeaves.delete(session);
    }
    return snapshot;
  }

  /**
   * Resolve the transcript file for an idle runtime that does not know one,
   * at most once per {@link IDLE_SESSION_FILE_RESOLUTION_THROTTLE_MS}. The
   * negative result (no file yet) is the hot case: a never-persisted session
   * is polled every few seconds, and re-scanning its directory each tick is
   * pure waste. `getActive` never uses this path, so prompt routing always
   * sees a fresh resolution.
   */
  private async idleSessionFilePath(ref: PiSessionRef, session: PiAgentSession): Promise<string | undefined> {
    const cached = this.idleSessionFileResolutions.get(session);
    const at = this.now().getTime();
    if (cached !== undefined && at - cached.at < IDLE_SESSION_FILE_RESOLUTION_THROTTLE_MS) return cached.path;
    const match = await this.sessionManager.resolveSessionFile(ref.cwd, ref.id);
    this.idleSessionFileResolutions.set(session, { at, path: match?.path });
    return match?.path;
  }

  private async getActive(ref: PiSessionRef, options: SessionOpenOptions = {}): Promise<ActiveSession<PiSessionRuntime>> {
    const eviction = this.idleEvictions.get(ref.id);
    if (eviction !== undefined) await eviction;
    this.assertSessionArchiveInactive(ref.id);
    if (options.writableOnly === true && this.isTreeExclusiveSessionIdentityActive(ref.id)) {
      throw new Error("Cannot open a session while a session lifecycle operation is active");
    }
    const active = this.activeForRef(ref);
    const pending = this.pendingSessionOpens.get(JSON.stringify([canonicalizeStoredCwd(ref.cwd), active?.runtime.session.sessionId ?? ref.id]));
    if (pending !== undefined) return this.recordRuntimeAccess(await pending.promise, options);
    if (active !== undefined) return this.recordRuntimeAccess(active, options);

    const archived = await this.getArchived(ref);
    if (options.writableOnly === true && archived !== undefined) {
      throw new Error("Archived sessions are read-only. Restore the session to continue.");
    }
    if (archived?.archivePath !== undefined) {
      const { archivePath } = archived;
      return this.openExistingSession(
        archived.sessionId,
        archived.cwd,
        () => this.sessionManager.open(archivePath),
        { notifications: "disabled", ...(options.passiveRead === true ? { passiveRead: true } : {}) },
      );
    }

    // Resolve the session file directly by id: opening one known session must
    // not depend on — or wait behind — a full transcript listing of its whole
    // workspace. `getActive` routes prompt/shell/runCommand, so coupling it to
    // the listing would let an in-flight listing serialize unrelated sends.
    const match = await this.sessionManager.resolveSessionFile(ref.cwd, ref.id);
    if (!match) throw new Error("Session not found");
    return this.openExistingSession(match.id, match.cwd, () => this.sessionManager.open(match.path), options);
  }

  private openExistingSession(
    sessionId: string,
    cwd: string,
    openSessionManager: () => PiSessionManager,
    options: SessionOpenOptions = {},
  ): Promise<ActiveSession<PiSessionRuntime>> {
    const eviction = this.idleEvictions.get(sessionId);
    if (eviction !== undefined) return eviction.then(() => this.openExistingSession(sessionId, cwd, openSessionManager, options));
    this.assertSessionArchiveInactive(sessionId);
    // Messaging cannot initialize a runtime while archival/replacement owns its identity.
    // Lifecycle owners such as reload still need to open their own replacement runtime.
    if (options.writableOnly === true && this.isTreeExclusiveSessionIdentityActive(sessionId)) {
      throw new Error("Cannot open a session while a session lifecycle operation is active");
    }
    const key = JSON.stringify([canonicalizeStoredCwd(cwd), sessionId]);
    const existing = this.pendingSessionOpens.get(key);
    const matchesFile = (entry: ActiveSession<PiSessionRuntime>): boolean => options.expectedSessionFile === undefined
      || activeSessionFileMatches(entry, options.expectedSessionFile);
    if (existing !== undefined) return existing.promise.then((opened) => matchesFile(opened)
      ? this.recordRuntimeAccess(opened, options)
      : this.openExistingSession(sessionId, cwd, openSessionManager, options));
    const active = this.activeForRef({ id: sessionId, cwd });
    if (active !== undefined && matchesFile(active)) return Promise.resolve(this.recordRuntimeAccess(active, options));

    const pending: PendingSessionOpen = {
      sessionId,
      promise: this.create(openSessionManager(), cwd, options),
    };
    pending.promise = pending.promise.finally(() => {
      if (this.pendingSessionOpens.get(key) === pending) this.pendingSessionOpens.delete(key);
    });
    this.pendingSessionOpens.set(key, pending);
    return pending.promise.then((opened) => this.recordRuntimeAccess(opened, options));
  }

  private recordRuntimeAccess(active: ActiveSession<PiSessionRuntime>, options: SessionOpenOptions): ActiveSession<PiSessionRuntime> {
    const { session } = active.runtime;
    if (options.passiveRead === true) this.notePassiveSessionRead(session);
    else this.idleTracker.observe(session, false);
    return active;
  }

  private notePassiveSessionRead(session: PiAgentSession): void {
    if (this.sessionIdleEvictionMs > 0) this.passiveSessionReadAt.set(session, this.idleNow());
  }

  private pendingSessionOpenPromises(sessionId?: string): Promise<ActiveSession<PiSessionRuntime>>[] {
    return [...this.pendingSessionOpens.values()]
      .filter((pending) => sessionId === undefined || pending.sessionId === sessionId)
      .map((pending) => pending.promise);
  }

  private async getArchived(ref: PiSessionRef): Promise<ArchivedSessionRecord | undefined> {
    const archived = await this.archiveStore.get(ref.id);
    if (archived === undefined) return undefined;
    if (archived.cwd !== ref.cwd) return undefined;
    return archived;
  }

  private isCurrentActiveSession(session: PiAgentSession): boolean {
    return this.active.get(session.sessionId)?.runtime.session === session;
  }

  /**
   * The command service tracks sessions by id alone; its callbacks only ever
   * run against a session the caller just resolved as active, so the cwd
   * needed for a full ref comes from that active runtime.
   */
  private activeSessionRef(sessionId: string): PiSessionRef {
    const active = this.active.get(sessionId);
    if (active === undefined) throw new Error("Session not found");
    return { id: sessionId, cwd: active.runtime.cwd };
  }

  private activeForRef(ref: PiSessionRef): ActiveSession<PiSessionRuntime> | undefined {
    const active = this.active.get(ref.id);
    return active !== undefined && refMatchesActiveSession(ref, active) ? active : undefined;
  }

  private startupSessionForRef(ref: PiSessionRef): PiAgentSession | undefined {
    const session = this.startupSessions.get(ref.id);
    return session !== undefined && refMatchesStartupSession(ref, session) ? session : undefined;
  }

  /**
   * The session to serve a read-only status or a dialog close for, while it
   * can still be found: active first, then still starting up, and only then
   * the on-demand open path (which a stale close on an idle session needs for
   * its status projection).
   */
  private async sessionForStatusOrDialogClose(ref: PiSessionRef): Promise<PiAgentSession> {
    const reachable = this.activeForRef(ref)?.runtime.session ?? this.startupSessionForRef(ref);
    if (reachable !== undefined) {
      this.notePassiveSessionRead(reachable);
      return reachable;
    }
    return this.getOrOpen(ref, { passiveRead: true });
  }

  /**
   * Construct a session while telling waiting browsers which phase of startup
   * they are waiting on. The reporting wraps the *whole* construction rather
   * than the inner bookkeeping `try`, because the runtime construction that runs
   * first is both the slowest phase and one that can fail on its own; a clear
   * that only ran for the later phases would leave a stale label behind.
   */
  private create(
    sessionManager: PiSessionManager,
    cwd: string,
    options: CreateSessionRuntimeOptions = {},
  ): Promise<ActiveSession<PiSessionRuntime>> {
    this.assertSessionArchiveInactive(sessionManager.getSessionId());
    const startup = this.startupProgress(sessionManager, options.startupIntent ?? "open", options.startupToken);
    const key = JSON.stringify([canonicalizeStoredCwd(cwd), sessionManager.getSessionId()]);
    // Early native observation must not admit ordinary operations before
    // session_start finishes. Track new sessions as well as on-demand opens so
    // close/dispose wait for startup before tearing down its runtime.
    const pending: PendingSessionOpen = {
      sessionId: sessionManager.getSessionId(),
      promise: this.createSessionRuntime(sessionManager, cwd, options, startup),
    };
    pending.promise = pending.promise.finally(() => {
      startup.end();
      if (this.pendingSessionOpens.get(key) === pending) this.pendingSessionOpens.delete(key);
      const session = this.active.get(pending.sessionId)?.runtime.session;
      if (session !== undefined) this.scheduleSelfArchive(session);
    });
    this.pendingSessionOpens.set(key, pending);
    return pending.promise;
  }

  private async createSessionRuntime(
    sessionManager: PiSessionManager,
    cwd: string,
    options: CreateSessionRuntimeOptions,
    startup: SessionStartupProgressReporter,
  ): Promise<ActiveSession<PiSessionRuntime>> {
    startup.report("runtime");
    const delegationToolsEnabled = options.creationProvenance === undefined
      && await sessionAllowsDelegationTools(sessionManager, this.sessionManager);
    const runtime = await this.createAgentRuntime(this.createRuntime, {
      cwd,
      agentDir: this.agentDir,
      sessionManager,
      delegationToolsEnabled,
      ...(options.initialModel === undefined ? {} : { initialModel: options.initialModel }),
      ...(options.initialThinkingLevel === undefined ? {} : { initialThinkingLevel: options.initialThinkingLevel }),
    });
    const active: ActiveSession<PiSessionRuntime> = { runtime, unsubscribe: noop };
    let boundSession = runtime.session;
    const startupSignal = options.startupSignal;
    const cancelStartup = (): void => { this.endSessionExtensionDialogs(boundSession.sessionId); };
    if (startupSignal !== undefined && !startupSignal.aborted) {
      startupSignal.addEventListener("abort", cancelStartup, { once: true });
    }
    let notificationGeneration = options.notificationGeneration;
    let notificationOwnership: "disabled" | "external" | "registered" | "replacement" = options.notifications === "disabled"
      ? "disabled"
      : notificationGeneration === undefined
        ? "registered"
        : "external";

    if (notificationOwnership === "registered") {
      const notificationIdentity = notificationIdentityForSession(runtime.session);
      const existingCandidate = this.notificationStore.beginReplacementForSession(
        notificationIdentity.sessionId,
        notificationIdentity.cwd,
      );
      if (existingCandidate !== undefined) {
        notificationGeneration = existingCandidate;
        notificationOwnership = "replacement";
      } else {
        const registration = this.notificationStore.registerSession(
          notificationIdentity.sessionId,
          notificationIdentity.cwd,
        );
        notificationGeneration = registration.generation;
        this.publishNotificationMutations(registration.mutations);
      }
    }
    if (notificationGeneration !== undefined) this.notificationGenerationBySession.set(runtime.session, notificationGeneration);

    try {
      startupSignal?.throwIfAborted();
      if (options.creationProvenance === "tracked-subsession") {
        await this.publishUnreadMutations(this.unreadStore.excludeSession(
          runtime.session.sessionId,
          canonicalizeStoredCwd(runtime.session.sessionManager.getCwd()),
        ));
      } else {
        await this.recoverSubsessionTrackingForOpenedSession(runtime.session);
      }
      startupSignal?.throwIfAborted();
      this.assertSessionArchiveInactive(runtime.session.sessionId);
      startup.report("extensions");
      // session_start hooks use the same native agent as ordinary prompts.
      // Observe them before binding extensions, including startup messages.
      this.bindRuntime(active);
      await this.bindSessionExtensions(runtime.session, notificationGeneration, startupSignal);
      startupSignal?.throwIfAborted();
      runtime.setRebindSession(async (session) => {
        const priorGeneration = notificationGeneration;
        let candidateGeneration: SessionNotificationGeneration | undefined;
        try {
          await this.prepareUnreadRuntimeRebind(boundSession, session);
          await this.recoverSubsessionTrackingForOpenedSession(session);
          if (priorGeneration !== undefined) {
            candidateGeneration = this.notificationStore.beginReplacement(priorGeneration, notificationIdentityForSession(session));
            this.notificationGenerationBySession.set(session, candidateGeneration);
          }
          this.bindRuntime(active, session);
          // The runtime being replaced parked every dialog the store still
          // holds for this session; settle those waits before the new
          // runtime's extensions can open fresh dialogs under the same id.
          this.endSessionExtensionDialogs(boundSession.sessionId);
          const changedIdentity = boundSession.sessionId !== session.sessionId;
          boundSession = session;
          // Publish existence as soon as status/dialog APIs can address it,
          // before session_start or arbitrary withSession code can park on a question.
          this.startupSessions.set(session.sessionId, session);
          if (changedIdentity) this.announceCreatedSession(active, session.sessionManager.getCwd());
          await this.bindSessionExtensions(session, candidateGeneration);
          if (candidateGeneration !== undefined) {
            this.publishNotificationMutations(this.notificationStore.commitReplacement(candidateGeneration));
            notificationGeneration = candidateGeneration;
          }
        } catch (error: unknown) {
          if (candidateGeneration !== undefined) {
            this.publishNotificationMutations(this.notificationStore.abortReplacement(candidateGeneration, "candidate"));
            notificationGeneration = candidateGeneration;
            this.notificationGenerationBySession.set(session, candidateGeneration);
          }
          throw error;
        }
      });
      startupSignal?.throwIfAborted();
      this.active.set(runtime.session.sessionId, active);
      if (notificationOwnership === "replacement" && notificationGeneration !== undefined) {
        this.publishNotificationMutations(this.notificationStore.commitReplacement(notificationGeneration));
        notificationOwnership = "external";
      }
      this.publishStatus(runtime.session);
      return active;
    } catch (error: unknown) {
      if (notificationGeneration !== undefined) {
        if (notificationOwnership === "registered") {
          this.publishNotificationMutations(this.notificationStore.clearSession(runtime.session.sessionId, "initialization-failed"));
        } else if (notificationOwnership === "replacement") {
          this.publishNotificationMutations(this.notificationStore.abortReplacement(notificationGeneration));
        }
      }
      active.unsubscribe();
      this.forgetUnreadActivity(boundSession);
      // A session_start dialog may already be parked when a later startup
      // step fails; its waiter dies with the runtime being torn down here.
      this.endSessionExtensionDialogs(boundSession.sessionId);
      let removedActive = false;
      for (const [sessionId, candidate] of this.active.entries()) {
        if (candidate !== active) continue;
        this.active.delete(sessionId);
        this.activities.delete(sessionId);
        this.clearAuthLossWarningsForSession(sessionId);
        this.clearCompactionPromptQueue(sessionId);
        removedActive = true;
      }
      if (removedActive) {
        this.workspaceActivity?.removeSession(runtime.session.sessionId, runtime.session.sessionManager.getCwd());
      }
      try {
        await runtime.session.abort();
      } finally {
        await runtime.dispose();
      }
      throw error;
    } finally {
      startupSignal?.removeEventListener("abort", cancelStartup);
    }
  }

  private async bindSessionExtensions(
    session: PiAgentSession,
    generation: SessionNotificationGeneration | undefined,
    startupSignal?: AbortSignal,
  ): Promise<void> {
    const startupDialogs = { signal: startupSignal };
    const uiContext = this.sessionUiContext(session, generation, startupDialogs);
    // A session_start hook can park this bind on a browser dialog. Keep
    // startup lookup and cancellation available for the duration of the bind,
    // including paths which resolve a dialog before session creation returns.
    this.startupSessions.set(session.sessionId, session);
    try {
      await session.bindExtensions({
        uiContext,
        mode: "rpc",
        commandContextActions: this.extensionCommandActions(session),
        onError: (error) => {
          const message = `${error.extensionPath}: ${error.error}`;
          const operation = McpAuthFlowService.current(session);
          if (operation) {
            operation.error(message);
            return;
          }
          this.publishActivity(session, { kind: "extensionError" }, "error", message);
          this.events.publish(session.sessionId, { type: "session.error", message });
        },
      });
    } finally {
      // Even a captured startup UI context must not carry plugin cancellation
      // into later user turns after startup has finished.
      startupDialogs.signal = undefined;
      this.startupSessions.delete(session.sessionId);
    }
  }

  private extensionCommandActions(session: PiAgentSession): ExtensionCommandContextActions {
    const ref = { id: session.sessionId, cwd: session.sessionManager.getCwd() };
    return {
      waitForIdle: () => {
        this.assertCurrentExtensionSession(session);
        return session.waitForIdle();
      },
      navigateTree: (targetId, options) => {
        const expectedLeafId = session.sessionManager.getLeafId();
        return this.runExtensionSessionControl(session, async () => {
          const result = await this.navigateSessionTree(ref, targetId, expectedLeafId, options ?? { summarize: false }, session);
          return { cancelled: result.cancelled };
        });
      },
      fork: (entryId, options) => {
        const expectedLeafId = session.sessionManager.getLeafId();
        const withSession = options?.withSession;
        let completeReplacement: (() => Promise<void>) | undefined;
        const forkOptions: PiForkOptions = {
          ...options,
          position: options?.position ?? "before",
          // Capture Pi's fresh context, but run user code after the host's
          // replacement reservation is released so fresh controls can work.
          ...(withSession === undefined ? {} : { withSession: (ctx) => {
            completeReplacement = () => withSession(ctx);
            return Promise.resolve();
          } }),
        };
        return this.runExtensionSessionControl(session, async () => {
          const runtime = this.active.get(ref.id)?.runtime;
          const result = await this.forkSessionTree(ref, { entryId, expectedLeafId }, forkOptions, session);
          if (!result.cancelled) {
            try {
              await completeReplacement?.();
            } catch (error: unknown) {
              // The fork is committed. Report callback failure on the current
              // runtime (which may have forked again), including its recoverable inbox.
              const current = runtime?.session;
              if (current !== undefined && this.isCurrentActiveSession(current)) {
                const message = errorMessage(error);
                current.extensionRunner.getUIContext().notify(message, "error");
                this.publishActivity(current, { kind: "extensionCallbackFailed" }, "error", message);
                this.events.publish(current.sessionId, { type: "session.error", message });
              }
              throw error;
            }
          }
          return { cancelled: result.cancelled };
        });
      },
      reload: () => this.runExtensionSessionControl(session, () => this.reloadSessionRuntime(session)),
      // These need host-owned creation/selection policies, not SDK runtime-only
      // replacement. Fail visibly until PI WEB supplies that integration.
      newSession: () => Promise.reject(new Error("ctx.newSession() is not supported in PI WEB. Start a new session from the web UI.")),
      switchSession: () => Promise.reject(new Error("ctx.switchSession() is not supported in PI WEB. Select a session from the web UI.")),
    };
  }

  private setSuggestedInput(sessionId: string, text: string | undefined): void {
    if (text === undefined || text === "") this.suggestedInputs.delete(sessionId);
    else this.suggestedInputs.set(sessionId, text);
  }

  private assertCurrentExtensionSession(session: PiAgentSession): void {
    if (!this.isCurrentActiveSession(session) || this.startupSessions.has(session.sessionId)) {
      throw new Error("This extension command belongs to an unavailable session runtime");
    }
  }

  private runExtensionSessionControl<T>(session: PiAgentSession, operation: () => Promise<T>): Promise<T> {
    return this.extensionCommandExecution.run({ ...this.extensionCommandExecution.getStore(), sessionControl: true }, async () => {
      this.assertCurrentExtensionSession(session);
      await this.assertWritable({ id: session.sessionId, cwd: session.sessionManager.getCwd() });
      this.assertCurrentExtensionSession(session);
      return operation();
    });
  }

  private replaceSessionNotificationContext(session: PiAgentSession, generation: SessionNotificationGeneration): void {
    session.extensionRunner.setUIContext(this.sessionUiContext(session, generation), "rpc");
  }

  private sessionUiContext(
    session: PiAgentSession,
    generation: SessionNotificationGeneration | undefined,
    startupDialogs?: { signal: AbortSignal | undefined },
  ): ExtensionUIContext {
    const baseUiContext = session.extensionRunner.getUIContext();
    const notify: ExtensionUIContext["notify"] = (message, type) => {
      const operation = McpAuthFlowService.current(session);
      if (operation) {
        operation.notify(message);
        return;
      }
      if (generation === undefined) {
        this.events.publish(session.sessionId, {
          type: "command.output",
          level: type === "error" ? "error" : "info",
          message,
        });
        return;
      }
      const added = this.notificationStore.addNotification(generation, message, type);
      this.publishNotificationMutations(added.mutations);
    };
    // PI WEB owns the browser-facing dialog, notification, and text-formatting
    // boundaries: the three dialog primitives park daemon-held Promises that
    // the browser answers, while every other UI method delegates to Pi's
    // headless defaults so unsupported surfaces cancel safely instead of
    // hanging.
    return new Proxy(baseUiContext, {
      get: (target, property, receiver): unknown => {
        if (property === "notify") return notify;
        if (property === "theme") return plainTextTheme;
        if (property === "confirm") {
          return (title: string, message: string, opts?: ExtensionUIDialogOptions) =>
            McpAuthFlowService.current(session)?.confirm(title, message, opts)
              ?? this.openExtensionDialog(session, { kind: "confirm", title, message }, opts, startupDialogs?.signal);
        }
        if (property === "select") {
          return (title: string, options: string[], opts?: ExtensionUIDialogOptions) =>
            McpAuthFlowService.current(session)?.select(title, options, opts)
              ?? this.openExtensionDialog(session, { kind: "select", title, options }, opts, startupDialogs?.signal);
        }
        if (property === "input") {
          return (title: string, placeholder: string | undefined, opts?: ExtensionUIDialogOptions) =>
            McpAuthFlowService.current(session)?.input(title, placeholder, opts)
              ?? this.openExtensionDialog(session, { kind: "input", title, placeholder }, opts, startupDialogs?.signal);
        }
        const value: unknown = Reflect.get(target, property, receiver);
        return value;
      },
    });
  }

  private publishNotificationMutations(mutations: readonly SessionNotificationMutation[]): void {
    for (const mutation of mutations) {
      this.events.publish(mutation.sessionId, mutation.inboxEvent);
      this.events.publishNotificationSummary(mutation.summaryEvent);
    }
  }

  private async prepareUnreadRuntimeRebind(previous: PiAgentSession, next: PiAgentSession): Promise<void> {
    const previousCwd = canonicalizeStoredCwd(previous.sessionManager.getCwd());
    this.unreadStore.forgetActivity(previous.sessionId, previousCwd);
    const nextCwd = canonicalizeStoredCwd(next.sessionManager.getCwd());
    if (previous.sessionId === next.sessionId && cwdPathsEqual(previousCwd, nextCwd)) return;
    this.unreadEligibilityRevision += 1;
    await this.publishUnreadMutations(this.unreadStore.forgetSession(previous.sessionId, previousCwd));
  }

  private forgetUnreadActivity(session: PiAgentSession): void {
    this.unreadStore.forgetActivity(
      session.sessionId,
      canonicalizeStoredCwd(session.sessionManager.getCwd()),
    );
  }

  private async forgetUnreadSessions(identities: readonly { sessionId: string; cwd: string }[]): Promise<void> {
    if (identities.length > 0) this.unreadEligibilityRevision += 1;
    const mutations: SessionUnreadMutation[] = [];
    for (const identity of identities) {
      mutations.push(...this.unreadStore.forgetSession(
        identity.sessionId,
        canonicalizeStoredCwd(identity.cwd),
      ));
    }
    await this.publishUnreadMutations(mutations);
  }

  private observeUnreadActivityState(session: PiAgentSession): void {
    const mutations = this.unreadStore.observeActivityState(
      session.sessionId,
      canonicalizeStoredCwd(session.sessionManager.getCwd()),
      this.hasActiveWork(session),
    );
    if (mutations.length === 0) return;
    void this.publishUnreadMutations(mutations).catch(() => undefined);
  }

  private publishUnreadMutations(mutations: readonly SessionUnreadMutation[]): Promise<void> {
    // The store applied the mutations already, so the status projection is told
    // now rather than after the durable flush: it reads in-memory unread state
    // and must not lag behind the rows the browser is about to see.
    if (mutations.length > 0) this.onUnreadChanged?.(mutations.some(({ event }) => event.unread !== null));
    this.enqueueUnreadMutations(mutations);
    this.unreadPublicationFlushRequested = true;
    if (this.unreadPublication === undefined && this.unreadPublicationRetryTimer !== undefined) {
      const failure = this.unreadPublicationFailure;
      return Promise.reject(failure instanceof Error
        ? failure
        : new Error("Session unread publication is awaiting retry", { cause: failure }));
    }
    return this.ensureUnreadPublication();
  }

  private ensureUnreadPublication(): Promise<void> {
    const existing = this.unreadPublication;
    if (existing !== undefined) return existing;

    const publication = this.drainUnreadPublication();
    this.unreadPublication = publication;
    void publication.then(
      () => {
        if (this.unreadPublication === publication) this.unreadPublication = undefined;
      },
      (error: unknown) => {
        if (this.unreadPublication === publication) this.unreadPublication = undefined;
        this.unreadPublicationFailure = error;
        this.logger.info(
          { error: error instanceof Error ? error.message : String(error) },
          "failed to publish durable session unread mutations",
        );
        this.scheduleUnreadPublicationRetry();
      },
    );
    return publication;
  }

  private async drainUnreadPublication(): Promise<void> {
    while (this.unreadPublicationFlushRequested || this.pendingUnreadMutations.length > 0) {
      this.unreadPublicationFlushRequested = false;
      const batch = this.pendingUnreadMutations.splice(0);
      let publishedCount = 0;
      try {
        await this.unreadStore.flush();
        for (const mutation of batch) {
          this.events.publishGlobal(mutation.event);
          publishedCount += 1;
        }
      } catch (error: unknown) {
        this.prependUnreadMutations(batch.slice(publishedCount));
        this.unreadPublicationFlushRequested = true;
        throw error;
      }
      this.unreadPublicationFailure = undefined;
      this.clearUnreadPublicationRetry();
    }
  }

  private enqueueUnreadMutations(mutations: readonly SessionUnreadMutation[]): void {
    this.pendingUnreadMutations.push(...mutations);
    this.trimPendingUnreadMutations();
  }

  private prependUnreadMutations(mutations: readonly SessionUnreadMutation[]): void {
    this.pendingUnreadMutations.unshift(...mutations);
    this.trimPendingUnreadMutations();
  }

  private trimPendingUnreadMutations(): void {
    const excess = this.pendingUnreadMutations.length - MAX_PENDING_UNREAD_MUTATIONS;
    if (excess > 0) this.pendingUnreadMutations.splice(0, excess);
  }

  private scheduleUnreadPublicationRetry(): void {
    if (this.unreadPublicationStopped || this.unreadPublicationRetryTimer !== undefined) return;
    const delay = this.unreadPublicationRetryDelayMs;
    this.unreadPublicationRetryDelayMs = Math.min(
      Math.max(delay * 2, this.unreadPublicationRetryInitialMs),
      Math.max(MAX_UNREAD_PUBLICATION_RETRY_MS, this.unreadPublicationRetryInitialMs),
    );
    this.unreadPublicationRetryTimer = setTimeout(() => {
      this.unreadPublicationRetryTimer = undefined;
      void this.ensureUnreadPublication().catch(() => undefined);
    }, delay);
    this.unreadPublicationRetryTimer.unref();
  }

  private clearUnreadPublicationRetry(): void {
    if (this.unreadPublicationRetryTimer !== undefined) clearTimeout(this.unreadPublicationRetryTimer);
    this.unreadPublicationRetryTimer = undefined;
    this.unreadPublicationRetryDelayMs = this.unreadPublicationRetryInitialMs;
  }

  connectSessionEvents(ref: PiSessionRef, lifetime: AbortSignal): PiWebHostPiSessionConnection {
    const active = this.active.get(ref.id);
    if (active?.runtime.session.sessionId !== ref.id
      || !cwdPathsEqual(active.runtime.session.sessionManager.getCwd(), ref.cwd)) {
      throw new Error("Selected session is not hosted in this workspace on this machine");
    }
    if (this.startupSessions.has(ref.id)) throw new Error("Selected session is still initializing its extensions");
    return this.sessionEvents.connect(active.runtime.session, lifetime);
  }

  private bindRuntime(active: ActiveSession<PiSessionRuntime>, session: PiAgentSession = active.runtime.session): void {
    active.unsubscribe();
    for (const [sessionId, candidate] of this.active.entries()) {
      if (candidate === active) {
        this.active.delete(sessionId);
        if (sessionId !== session.sessionId) this.clearCompactionPromptQueue(sessionId);
      }
    }
    this.restoreSubsessionReceipts(session);
    this.reconcileRuntimeMessageCount(session);
    this.interventionStates.set(session, sessionInterventionRequired(session.sessionManager.getEntries?.() ?? session.sessionManager.getBranch()));
    this.publishedSessionNames.set(session, { sessionId: session.sessionId, name: session.sessionName });
    this.statistics.initialize(session);
    let publicMetadata = metadataFromActiveSession(session);
    const unsubscribe = session.subscribe((event) => {
      const eventType = getString(event, "type");
      if (eventType === "agent_start" || eventType === "entry_appended" || eventType === "agent_settled") this.idleTracker.observe(session, false);
      if (eventType === "session_info_changed") this.publishSessionName(session);
      const message = getProperty(event, "message");
      const inbox = this.subsessionInbox(session.sessionId, session.sessionFile);
      if (eventType === "agent_start") {
        this.restoreSubsessionReceipts(session, false);
      }
      const entry = getProperty(event, "entry");
      if (eventType === "entry_appended") {
        const metadata = sessionUiMetadataFromEntry(entry, publicMetadata);
        if (metadata !== undefined) {
          publicMetadata = metadata;
          this.events.publishGlobal({ type: "session.metadata", sessionId: session.sessionId, metadata });
        }
      }
      // Regular message_end precedes persistence; boundary drafts instead emit
      // entry_appended. Only message entries contribute to the transcript count.
      const role = getString(message, "role");
      if (eventType === "agent_start" || eventType === "agent_end" || eventType === "agent_settled" || eventType === "turn_end"
        || eventType === "tool_execution_start" || eventType === "tool_execution_update" || eventType === "tool_execution_end"
        || (role === "assistant" && (eventType === "message_start" || eventType === "message_update" || eventType === "message_end"))
        || (role === "toolResult" && eventType === "message_end")) {
        this.lastAgentProgressTimes.set(session, this.now().toISOString());
      }
      this.observeSelfArchiveRequest(session, eventType, message, event);
      if (eventType === "message_end") {
        if (requestsHumanIntervention(message)) this.setInterventionRequired(session, true);
        // The transcript alone decides, matching the client's open-question
        // rule: a run woken by a passive notice keeps the request open until
        // the agent replies, and steering delivered mid-run closes it.
        else if (continuesConversation(message)) this.setInterventionRequired(session, false);
      }
      if ((eventType === "message_end" && (role === "user" || role === "assistant" || role === "toolResult" || role === "system"))
        || (eventType === "entry_appended" && getString(entry, "type") === "message")) {
        this.runtimeMessageCounts.set(session, this.runtimeMessageCount(session) + 1);
      }
      // Reconcile once after the run has actually settled, not per streamed
      // update or per message. Tree changes can replace the branch entirely.
      if (eventType === "agent_settled" || eventType === "session_tree") this.reconcileRuntimeMessageCount(session);
      if (eventType === "entry_appended" && getString(entry, "type") === "custom_message"
        && getString(entry, "customType") === SUBSESSION_NOTIFICATION_CUSTOM_TYPE) {
        inbox.receive(completionReceiptIds(getProperty(entry, "details")));
      }
      // message_end listeners run before SDK persistence. These later
      // boundaries can safely reconcile committed messages and failed intents.
      if (eventType === "turn_end" || eventType === "agent_settled") this.restoreSubsessionReceipts(session);
      if (eventType === "agent_settled") this.scheduleSubsessionDelivery(session);
      if (eventType === "message_start" && getString(message, "role") === "assistant") {
        this.assistantStreamIds.set(session, randomUUID());
      }
      const streamId = this.assistantStreamIds.get(session);
      if ((eventType === "message_start" || eventType === "message_update") && getString(message, "role") === "assistant") {
        // SDK state advances before async extension hooks finish. Capture only
        // published messages, detaching even blocks left intact by projection.
        this.publishedAssistantPartials.set(session, structuredClone(
          annotateAssistantStreamId(annotateAssistantThinkingLevel(projectBrowserMessage(message), session.thinkingLevel), streamId),
        ));
      } else if ((eventType === "message_end" && getString(message, "role") === "assistant") || eventType === "agent_end") {
        this.publishedAssistantPartials.delete(session);
      }
      const clientEvent = toClientEvent(event, session.thinkingLevel, streamId);
      if ((clientEvent.type === "message.end" || clientEvent.type === "message.append") && clientEvent.message !== undefined) {
        clientEvent.message = this.browserTranscriptMessage(session, clientEvent.message);
      }
      this.events.publish(session.sessionId, clientEvent, { id: session.sessionId, cwd: session.sessionManager.getCwd() });
      if ((eventType === "message_end" && getString(message, "role") === "assistant") || eventType === "agent_end") {
        this.assistantStreamIds.delete(session);
      }
      this.publishActivityForEvent(session, event);
      if (eventType === "message_start" && getString(message, "role") === "user") this.suggestedInputs.delete(session.sessionId);
      if (eventType === "agent_end") this.abortRunScopedExtensionDialogs(session.sessionId);
      if (eventType === "compaction_end") {
        if (getString(event, "reason") === "manual") this.manualCompactionEnded.add(session);
        this.publishCompactionOutcome(session, event);
        this.scheduleCompactionQueueDrain(session.sessionId);
      }
      if (eventType === "compaction_end" || eventType === "bash_execution_end") this.scheduleSubsessionDelivery(session);
      if (eventType === "agent_start" || eventType === "agent_end") this.scheduleCompactionQueueDrain(session.sessionId);
      // Avoid publishing status for each content update; heartbeats carry the latest progress time.
      if (eventType !== "message_update" && eventType !== "tool_execution_update" && eventType !== "bash_execution_update") {
        this.publishStatus(session);
      }
      this.updateSubsessionTracking(session, eventType === "agent_start", eventType === "agent_settled");
    });
    active.unsubscribe = () => {
      this.commandService.clearPendingSelections(session);
      this.clearSubsessionDelivery(session);
      this.sessionEvents.close(session);
      unsubscribe();
      this.publishedAssistantPartials.delete(session);
      this.assistantStreamIds.delete(session);
      this.selfArchiveRequests.delete(session);
    };
    this.active.set(session.sessionId, active);
  }

  private observeSelfArchiveRequest(session: PiAgentSession, eventType: string | undefined, message: unknown, event: unknown): void {
    if (eventType === "message_end" && getString(message, "role") === "toolResult"
      && getString(message, "toolName") === "archive_self" && getBoolean(message, "isError") === false
      && getBoolean(getProperty(message, "details"), "archiveSelf") === true) {
      const toolCallId = getString(message, "toolCallId");
      if (toolCallId !== undefined) this.selfArchiveRequests.set(session, { sessionId: session.sessionId, toolCallId, persisted: false, settled: false });
      return;
    }
    const request = this.selfArchiveRequests.get(session);
    if (request === undefined) return;
    const role = getString(message, "role");
    if (eventType === "agent_start" || eventType === "session_tree"
      || (eventType === "message_start" && (role === "user" || role === "assistant" || role === "custom"))
      || (eventType === "agent_settled" && getBoolean(event, "aborted") === true)) {
      this.selfArchiveRequests.delete(session);
      this.notifySelfArchive(session, "Self-archival canceled because the conversation continued or was interrupted.", "warning");
    } else if (eventType === "turn_end") {
      request.persisted = true;
    } else if (eventType === "agent_settled") {
      if (!request.persisted) {
        this.selfArchiveRequests.delete(session);
        this.notifySelfArchive(session, "Self-archival canceled because the tool result was not committed.", "error");
        return;
      }
      // message_end precedes SDK persistence; settlement follows committed tool
      // results and all automatic continuations. Never act on agent_end alone.
      request.settled = true;
      this.scheduleSelfArchive(session);
    }
  }

  private scheduleSelfArchive(session: PiAgentSession): void {
    if (this.selfArchiveStopped) return;
    if (this.selfArchiveRequests.get(session)?.settled !== true || this.selfArchiveScheduled.has(session)) return;
    this.selfArchiveScheduled.add(session);
    // Leave the SDK event stack and let the host prompt receipt release before
    // closing the runtime. A still-held receipt rechecks in endSessionEntryMutation.
    setTimeout(() => {
      this.selfArchiveScheduled.delete(session);
      const request = this.selfArchiveRequests.get(session);
      if (this.selfArchiveStopped || request?.settled !== true) return;
      if (!this.isCurrentActiveSession(session) || request.sessionId !== session.sessionId) {
        this.selfArchiveRequests.delete(session);
        return;
      }
      if (this.isSessionEntryMutationActive(session) || this.pendingSessionOpenPromises(session.sessionId).length > 0) return;
      this.selfArchiveRequests.delete(session);
      if (this.hasActiveWork(session)) {
        this.notifySelfArchive(session, "Self-archival canceled because this session has active or queued work.", "warning");
        return;
      }
      const operation = this.archiveSessionTree(session, "tracked-subsessions").then(async () => {
        try {
          await this.onSessionArchived?.(session.sessionManager.getCwd());
        } catch (error: unknown) {
          this.logger.info({ sessionId: request.sessionId, error: errorMessage(error) }, "could not refresh session lists after self-archival");
          this.notifySelfArchive(session, "Session archived, but the session list could not refresh. Reload the browser.", "warning");
        }
      }).catch((error: unknown) => {
        const message = `Self-archival did not finish: ${errorMessage(error)}`;
        this.logger.info({ sessionId: request.sessionId, toolCallId: request.toolCallId, error: errorMessage(error) }, "self-archival failed");
        this.events.publish(request.sessionId, { type: "session.error", message });
        this.notifySelfArchive(session, message, "error");
      }).finally(() => {
        this.selfArchiveOperations.delete(operation);
      });
      this.selfArchiveOperations.add(operation);
    }, 0);
  }

  private notifySelfArchive(session: PiAgentSession, message: string, severity: "warning" | "error"): void {
    const cwd = session.sessionManager.getCwd();
    let generation = this.notificationStore.currentGeneration(session.sessionId, cwd);
    // Archive closes the runtime before persistence; its extension generation
    // may already be gone. Keep failures visible even without an open browser.
    if (generation === undefined) {
      const registration = this.notificationStore.registerSession(session.sessionId, cwd);
      generation = registration.generation;
      this.publishNotificationMutations(registration.mutations);
    }
    this.publishNotificationMutations(this.notificationStore.addNotification(generation, message, severity).mutations);
  }

  private assertSessionArchiveInactive(sessionId: string): void {
    if (this.archivingSessionIds.has(sessionId)) throw new Error("Session archival is in progress. Wait for it to finish before continuing.");
  }

  private publishCompactionOutcome(session: PiAgentSession, event: unknown): void {
    const aborted = getBoolean(event, "aborted") === true;
    const errorMessage = getString(event, "errorMessage");
    const automatic = getString(event, "reason") !== "manual";
    const presentation: SessionNotificationPresentation | undefined = aborted
      ? { kind: automatic ? "automaticCompactionCancelled" : "compactionCancelled" }
      : errorMessage === undefined ? undefined : { kind: "compactionFailed" };
    const message = presentation === undefined ? undefined : sessionNotificationSources[presentation.kind];
    if (!aborted && errorMessage !== undefined) {
      this.events.publish(session.sessionId, { type: "session.diagnostic", message: errorMessage });
    }
    this.publishActivity(session, aborted
      ? { kind: "compactionCancelled", detailKind: automatic ? "automaticCompactionCancelled" : "compactionCancelled" }
      : errorMessage === undefined ? { kind: "compactionComplete" } : { kind: "compactionFailed", detailKind: "compactionFailed" },
      !aborted && errorMessage !== undefined ? "error" : "idle", message);
    // Successful compaction already has a canonical summary in the transcript.
    // Keep cancellation/failure feedback in the refresh-safe session inbox only.
    const generation = this.notificationGenerationBySession.get(session);
    if (message !== undefined && generation !== undefined) {
      this.publishNotificationMutations(this.notificationStore.addNotification(generation, message, aborted ? "info" : "error", presentation).mutations);
    }
  }

  private scheduleCompactionQueueDrain(sessionId: string, delayMs = 0): void {
    if (!this.compactionPromptQueues.has(sessionId) || this.compactionDrainTimers.has(sessionId)) return;
    const timer = setTimeout(() => {
      this.compactionDrainTimers.delete(sessionId);
      this.drainCompactionPromptQueue(sessionId);
    }, delayMs);
    this.compactionDrainTimers.set(sessionId, timer);
  }

  private drainCompactionPromptQueue(sessionId: string): void {
    const active = this.active.get(sessionId);
    if (active === undefined) return;
    const { session } = active.runtime;
    if (session.isCompacting) {
      this.scheduleCompactionQueueDrain(sessionId, 100);
      return;
    }

    if (session.isStreaming) {
      const queued = this.takeCompactionPromptQueue(sessionId);
      if (queued.length === 0) return;
      this.publishStatus(session);
      for (const prompt of queued) void this.submitHeldPrompt(session, prompt, prompt.kind);
      return;
    }

    const prompt = this.shiftCompactionPrompt(sessionId);
    if (prompt === undefined) return;
    this.publishStatus(session);
    const submitted = this.submitHeldPrompt(session, prompt);
    void submitted.finally(() => { this.scheduleCompactionQueueDrain(sessionId); });
  }

  private submitHeldPrompt(session: PiAgentSession, prompt: QueuedPrompt, kind?: QueuedPromptKind): Promise<void> {
    if (prompt.message === undefined) return this.submitPrompt(session, prompt.text, kind, prompt.images, prompt.echoUserMessage ?? true);
    // Use the public session API even after the queue adapter has been disabled.
    // Keep auth, run ownership and settlement SDK-owned; text is already expanded.
    const images = prompt.message.role === "user" && Array.isArray(prompt.message.content)
      ? prompt.message.content.filter((part): part is ImageContent => part.type === "image") : [];
    return this.beginPromptSubmission(session, prompt.text, kind, images, true, false).catch(() => undefined);
  }

  private takeCompactionPromptQueue(sessionId: string): QueuedPrompt[] {
    const queued = this.compactionPromptQueues.get(sessionId) ?? [];
    this.compactionPromptQueues.delete(sessionId);
    return queued;
  }

  private shiftCompactionPrompt(sessionId: string): QueuedPrompt | undefined {
    const queue = this.compactionPromptQueues.get(sessionId);
    const steeringIndex = queue?.findIndex((prompt) => prompt.kind === "steer") ?? -1;
    const prompt = queue?.splice(steeringIndex < 0 ? 0 : steeringIndex, 1)[0];
    if (queue === undefined || queue.length === 0) this.compactionPromptQueues.delete(sessionId);
    return prompt;
  }

  private clearCompactionPromptQueue(sessionId: string): void {
    this.compactionPromptQueues.delete(sessionId);
    const timer = this.compactionDrainTimers.get(sessionId);
    if (timer !== undefined) {
      clearTimeout(timer);
      this.compactionDrainTimers.delete(sessionId);
    }
  }

  private clearCompactionDrainTimers(): void {
    for (const timer of this.compactionDrainTimers.values()) clearTimeout(timer);
    this.compactionDrainTimers.clear();
  }

  private flushDeferredTreeNavigationWork(session: PiAgentSession): void {
    this.restoreSubsessionReceipts(session);
    this.scheduleSubsessionDelivery(session);
  }

  applyAuthChange(change: AuthChange = {}): void {
    // ModelRuntime.login()/logout() refresh the shared runtime before AuthService
    // emits the change, so no refresh is needed here. Keeping this synchronous
    // also lets every active session observe the same committed auth snapshot.
    for (const active of this.active.values()) {
      const { session } = active.runtime;
      this.syncCurrentModelAuthWarning(session, change.removedProviderId);
      this.publishStatus(session);
    }
  }

  private syncCurrentModelAuthWarning(session: PiAgentSession, removedProviderId: string | undefined): void {
    const model = session.model;
    if (model === undefined) return;
    if (model.provider === "unknown" && model.id === "unknown") return;
    const warningKey = authLossWarningKey(session.sessionId, model.provider, model.id);
    const registered = session.modelRuntime.getModel(model.provider, model.id);
    if (registered === undefined) return;
    if (session.modelRuntime.hasConfiguredAuth(model.provider)) {
      this.authLossWarnings.delete(warningKey);
      return;
    }
    if (removedProviderId === undefined || model.provider !== removedProviderId || this.authLossWarnings.has(warningKey)) return;
    this.authLossWarnings.add(warningKey);
    this.events.publish(session.sessionId, {
      type: "command.output",
      level: "error",
      message: `Authentication for ${model.provider}/${model.id} was removed. Use /model to select another model.`,
      presentation: { kind: "modelAuthRemoved", provider: model.provider, model: model.id },
    });
  }

  private clearAuthLossWarningsForSession(sessionId: string): void {
    const prefix = `${sessionId}:`;
    for (const key of this.authLossWarnings) {
      if (key.startsWith(prefix)) this.authLossWarnings.delete(key);
    }
  }

  private publishSessionName(session: PiAgentSession): void {
    const previous = this.publishedSessionNames.get(session);
    if (previous?.sessionId === session.sessionId && previous.name === session.sessionName) return;
    this.publishedSessionNames.set(session, { sessionId: session.sessionId, name: session.sessionName });
    const event = session.sessionName === undefined
      ? { type: "session.name", sessionId: session.sessionId } as const
      : { type: "session.name", sessionId: session.sessionId, name: session.sessionName } as const;
    this.events.publish(session.sessionId, event);
    this.events.publishGlobal(event);
  }

  private publishHeartbeats(): void {
    for (const active of this.active.values()) {
      const { session } = active.runtime;
      // Re-evaluate subsession completion here too: agent_end can arrive while
      // the session still reports active work transiently, so the event-driven
      // latch may not fire. The heartbeat re-checks once the session settles.
      this.updateSubsessionTracking(session);
      // Idle sessions also need the final committed usage after message_end.
      // Operational publications only read this snapshot; they never refresh it.
      const statisticsChanged = this.refreshStatistics(session);
      void this.refreshActivityMarker(session);
      const activity = this.activities.get(session.sessionId);
      this.observeSessionIdleness(session);
      if (!this.hasActiveWork(session)) {
        if (statisticsChanged || activity?.phase === "active") this.publishStatus(session);
        continue;
      }
      this.publishStatus(session);
      if (activity?.phase === "active") this.publishActivity(session, activity.runtimePresentation, "active", activity.detail);
      else this.publishActivity(session, this.activityPresentationFromStatus(session), "active");
    }
  }

  private observeSessionIdleness(session: PiAgentSession): { readonly since: number } | undefined {
    return this.idleTracker.observe(session, !this.hasActiveWork(session));
  }

  /** A delay here is not activity: the same idle period remains eligible for retry. */
  private canEvictIdleRuntime(session: PiAgentSession): boolean {
    const id = session.sessionId;
    const lastRead = this.passiveSessionReadAt.get(session);
    // Browser-local command pickers need no separate retention: viewing keeps
    // them alive, and teardown invalidates abandoned requests.
    return !this.idleEvictionStopped && this.isCurrentActiveSession(session)
      && !this.startupSessions.has(id) && this.pendingSessionOpenPromises(id).length === 0
      && !this.archivingSessionIds.has(id) && !this.isTreeExclusiveSessionIdentityActive(id)
      && !this.selfArchiveRequests.has(session)
      && this.subsessionNotifyArmed.get(id) !== true && !this.subsessionDeliveringParents.has(session)
      && !this.subsessionDeliveryTimers.has(session)
      && !this.mcpAuthFlows.hasSessionOperation(id)
      && this.pendingExtensionDialogStore.pendingDialogs(id).length === 0
      && !this.unpersistedTreeBranchLeaves.has(session) && !this.suggestedInputs.has(id)
      && !this.notificationStore.hasNotifications(id)
      && !this.events.hasSessionSubscribers(id)
      && (lastRead === undefined || this.idleNow() - lastRead >= PASSIVE_SESSION_READ_GRACE_MS)
      && nonEmptyString(session.sessionFile) !== undefined;
  }

  private async evictIdleSessions(): Promise<void> {
    if (this.idleEvictionStopped || this.idleEvictionSweeping) return;
    this.idleEvictionSweeping = true;
    try {
      for (const { runtime: { session } } of [...this.active.values()]) {
        const period = this.observeSessionIdleness(session);
        if (period === undefined || this.idleNow() - period.since < this.sessionIdleEvictionMs) continue;
        try {
          if (!this.canEvictIdleRuntime(session)) continue;
          const { sessionId } = session;
          const cwd = session.sessionManager.getCwd();
          // A filename alone doesn't mean the saved session is discoverable or even exists.
          const saved = await this.sessionManager.resolveSessionFile(cwd, sessionId);
          const stillEligible = (): boolean => this.observeSessionIdleness(session) === period && this.canEvictIdleRuntime(session);
          if (saved?.id !== sessionId || !sessionFileMatches(session, saved.path) || !stillEligible()) continue;
          if (this.sessionEvents.vetoesIdleEviction(session, this.idleNow() - period.since) || !stillEligible()) continue;
          this.evictIdleRuntime(sessionId, cwd);
        } catch (error: unknown) {
          this.logger.info({ sessionId: session.sessionId, err: error }, "could not evict idle session runtime");
        }
      }
    } finally {
      this.idleEvictionSweeping = false;
    }
  }

  private evictIdleRuntime(sessionId: string, cwd: string): void {
    let finish = noop;
    const completion = new Promise<void>((resolve) => { finish = resolve; });
    // Publish the reservation before detaching the runtime. Lookups after the
    // detach wait for shutdown, then go through the normal on-demand open path.
    this.idleEvictions.set(sessionId, completion);
    void (async () => {
      try {
        await this.disposeActiveRuntime(sessionId, CLEAR_RUNTIME_NOTIFICATIONS);
      } catch (error: unknown) {
        this.logger.info({ sessionId, err: error }, "idle session runtime disposal failed");
      } finally {
        this.idleEvictions.delete(sessionId);
        finish();
      }
      try {
        await this.onSessionRuntimeEvicted?.(cwd);
      } catch (error: unknown) {
        this.logger.info({ sessionId, err: error }, "could not publish idle session runtime eviction");
      }
    })();
  }

  private refreshStatistics(session: PiAgentSession): boolean {
    try {
      return this.statistics.refresh(session);
    } catch (error: unknown) {
      this.logger.info({ sessionId: session.sessionId, error: errorMessage(error) }, "could not refresh session statistics; keeping the previous snapshot");
      return false;
    }
  }

  private activityPresentationFromStatus(session: PiAgentSession): RuntimeActivityPresentation {
    if (this.treeNavigations.has(session)) return { kind: "navigatingTree" };
    if (this.isSessionEntryMutationActive(session)) return { kind: "updatingSession" };
    if (session.isCompacting) return { kind: "compacting" };
    if (session.isBashRunning) return { kind: "runningBash" };
    if (session.isStreaming) return { kind: "agentRunning" };
    if (this.pendingMessageCount(session) > 0) return { kind: "queued" };
    return { kind: "active" };
  }

  private hasActiveWork(session: PiAgentSession): boolean {
    const execution = this.extensionCommandExecution.getStore();
    const ownCommandReceipt = execution?.sessionControl === true
      && execution.submission?.active === true && execution.submission.session === session ? 1 : 0;
    return this.treeNavigations.has(session)
      || this.isSessionEntryMutationActive(session, ownCommandReceipt)
      || this.isTreeExclusiveOperationActive(session)
      || sessionHasActiveWork(session, this.compactionQueuedMessages(session.sessionId).length);
  }

  private async runTreeExclusiveOperation<T>(
    targets: readonly TreeExclusiveOperationTarget[],
    activeError: string,
    operation: () => Promise<T>,
  ): Promise<T> {
    const sessionIds = new Set<string>();
    const runtimes = new Set<PiSessionRuntime>();
    const sessions = new Set<PiAgentSession>();
    for (const target of targets) {
      if (this.isTreeExclusiveSessionIdentityActive(target.sessionId)) throw new Error(activeError);
      const runtime = target.runtime ?? (target.session === undefined ? undefined : this.activeRuntimeForSession(target.session));
      const session = target.session ?? runtime?.session;
      if (session !== undefined && this.hasActiveWork(session)) throw new Error(activeError);
      sessionIds.add(target.sessionId);
      if (runtime !== undefined) runtimes.add(runtime);
      if (session !== undefined) sessions.add(session);
    }

    this.sessionLifecycleRevision += 1;
    for (const sessionId of sessionIds) {
      this.treeExclusiveSessionOperationCounts.set(sessionId, (this.treeExclusiveSessionOperationCounts.get(sessionId) ?? 0) + 1);
    }
    for (const runtime of runtimes) {
      this.treeExclusiveRuntimeOperationCounts.set(runtime, (this.treeExclusiveRuntimeOperationCounts.get(runtime) ?? 0) + 1);
    }
    for (const session of sessions) this.observeUnreadActivityState(session);

    try {
      return await operation();
    } finally {
      this.sessionLifecycleRevision += 1;
      for (const runtime of runtimes) decrementWeakCount(this.treeExclusiveRuntimeOperationCounts, runtime);
      for (const sessionId of sessionIds) decrementMapCount(this.treeExclusiveSessionOperationCounts, sessionId);
      for (const session of sessions) {
        if (this.isCurrentActiveSession(session)) this.observeUnreadActivityState(session);
      }
    }
  }

  private isTreeExclusiveSessionIdentityActive(sessionId: string): boolean {
    return (this.treeExclusiveSessionOperationCounts.get(sessionId) ?? 0) > 0;
  }

  private isTreeExclusiveOperationActive(session: PiAgentSession): boolean {
    if (this.isTreeExclusiveSessionIdentityActive(session.sessionId)) return true;
    const runtime = this.activeRuntimeForSession(session);
    return runtime !== undefined && (this.treeExclusiveRuntimeOperationCounts.get(runtime) ?? 0) > 0;
  }

  private activeRuntimeForSession(session: PiAgentSession): PiSessionRuntime | undefined {
    for (const active of new Set(this.active.values())) {
      if (active.runtime.session === session) return active.runtime;
    }
    return undefined;
  }

  private assertTreeNavigationInactive(session: PiAgentSession, action: string): void {
    if (this.treeNavigations.has(session)) throw new Error(`Cannot ${action} while session tree navigation is active`);
  }

  private async runSessionEntryMutation<T>(session: PiAgentSession, action: string, operation: () => Promise<T>): Promise<T> {
    this.beginSessionEntryMutation(session, action);
    try {
      return await operation();
    } finally {
      this.endSessionEntryMutation(session);
    }
  }

  private beginSessionEntryMutation(session: PiAgentSession, action: string): void {
    this.assertSessionArchiveInactive(session.sessionId);
    if (this.selfArchiveRequests.delete(session)) {
      this.notifySelfArchive(session, "Self-archival canceled because new session work was submitted.", "warning");
    }
    this.mcpAuthFlows.assertSessionAvailable(session.sessionId);
    this.assertTreeNavigationInactive(session, action);
    this.sessionEntryMutationCounts.set(session, (this.sessionEntryMutationCounts.get(session) ?? 0) + 1);
    this.idleTracker.observe(session, false);
    this.observeUnreadActivityState(session);
  }

  private endSessionEntryMutation(session: PiAgentSession): void {
    const remaining = (this.sessionEntryMutationCounts.get(session) ?? 1) - 1;
    if (remaining <= 0) this.sessionEntryMutationCounts.delete(session);
    else this.sessionEntryMutationCounts.set(session, remaining);
    this.observeSessionIdleness(session);
    this.observeUnreadActivityState(session);
    if (remaining <= 0 && !this.subsessionDeliveringParents.has(session)) this.scheduleSubsessionDelivery(session);
    if (remaining <= 0) this.scheduleSelfArchive(session);
  }

  private isSessionEntryMutationActive(session: PiAgentSession, ignoredReceipts = 0): boolean {
    return (this.sessionEntryMutationCounts.get(session) ?? 0) > ignoredReceipts;
  }

  private publishActivityForEvent(session: PiAgentSession, event: unknown): void {
    const eventType = getString(event, "type");
    if (eventType === undefined) return;
    if (eventType === "agent_start") { this.publishActivity(session, { kind: "agentRunning" }, "active"); return; }
    if (eventType === "agent_end") {
      this.publishActivity(session, { kind: "idle" }, "idle");
      setTimeout(() => {
        if (!this.isCurrentActiveSession(session)) return;
        this.publishActivity(session, { kind: "idle" }, "idle");
        this.publishStatus(session);
      }, 250);
      return;
    }
    if (eventType === "turn_end") { this.publishActivity(session, { kind: "turnComplete" }, "idle"); return; }
    if (eventType === "message_start") { this.publishActivity(session, { kind: "messageStarted" }, "active"); return; }
    if (eventType === "message_end") { this.publishActivity(session, { kind: "messageComplete" }, "idle"); return; }
    if (eventType === "message_update") { this.publishActivity(session, { kind: "receivingResponse" }, "active"); return; }
    // Streamed output belongs to the running tool, not the generic event fallback.
    if (eventType === "tool_execution_start" || eventType === "tool_execution_update") {
      this.publishActivity(session, { kind: "runningTool" }, "active", getString(event, "toolName"));
      return;
    }
    if (eventType === "tool_execution_end") {
      const isError = getBoolean(event, "isError") === true;
      this.publishActivity(session, isError ? { kind: "toolFailed" } : { kind: "toolComplete" }, isError ? "error" : "idle", getString(event, "toolName"));
      return;
    }
    if (eventType === "bash_execution_start") { this.publishActivity(session, { kind: "runningBash" }, "active"); return; }
    if (eventType === "bash_execution_end") { this.publishActivity(session, { kind: "bashComplete" }, "idle"); return; }
    // Persisted entries are transcript data, not a change of what the agent is
    // doing: extensions write them mid-turn while a tool is still running.
    if (eventType === "entry_appended") return;
    if (this.hasActiveWork(session)) this.publishActivity(session, { kind: "event", value: eventType }, "active");
  }

  /**
   * Build the reporter for one session construction.
   *
   * The session id is known before any await — a `SessionManager` has its id
   * from construction — so the daemon can name what it is starting even though
   * the `PiAgentSession` that {@link publishActivity} needs does not exist yet.
   * Without an id there is nothing to report against, so the reporter stays
   * silent and the browser keeps its own generic wording.
   */
  private startupProgress(sessionManager: PiSessionManager, intent: "create" | "open", startupToken: string | undefined): SessionStartupProgressReporter {
    const sessionId = sessionManager.getSessionId();
    if (sessionId === "") return { report: noop, end: noop };
    const label = intent === "create" ? "Creating session" : "Opening session";
    return {
      report: (stage) => {
        const catalogRefreshing = this.catalogRefreshStatus?.isRefreshInFlight() === true;
        const phase = stage === "runtime" ? STARTUP_PHASE_RUNTIME : STARTUP_PHASE_EXTENSIONS;
        const detail = catalogRefreshing ? `${phase} · ${STARTUP_CONCURRENT_CATALOG_REFRESH}` : phase;
        this.publishStartupProgress(sessionId, startupToken, label, "active", detail, { intent, stage, catalogRefreshing });
      },
      end: () => {
        // A real activity published during the window (an extension error, say)
        // is the truth about this session and must survive the clear.
        if (this.activities.has(sessionId)) return;
        this.publishStartupProgress(sessionId, startupToken, "idle", "idle", undefined);
      },
    };
  }

  /**
   * Report startup progress on the global channel only, echoing the caller's
   * correlation token so a waiting browser row recognises its own construction.
   *
   * Unlike {@link publishActivity} this deliberately records nothing: no
   * `activities` entry, no workspace activity, no unread observation. There is
   * no session to own that state, and a failed creation would leave it stranded.
   *
   * Every report is marked `startup`, which is what keeps a session that is
   * merely opening from counting as one doing work. This is the only publisher
   * that sets the marker, and because it writes no `activities` entry no later
   * heartbeat re-publication can carry it.
   */
  private publishStartupProgress(sessionId: string, startupToken: string | undefined, label: string, phase: "active" | "idle", detail: string | undefined, startupPresentation?: SessionActivity["startupPresentation"]): void {
    const at = new Date().toISOString();
    const activity: SessionActivity = {
      sessionId, phase, label, at, startup: true,
      ...(detail === undefined ? {} : { detail }),
      ...(startupPresentation === undefined ? {} : { startupPresentation }),
    };
    this.events.publishGlobal(startupToken === undefined ? { type: "session.startup", activity } : { type: "session.startup", startupToken, activity });
  }

  private publishActivity(session: PiAgentSession, runtimePresentation: RuntimeActivityPresentation, phase: "active" | "idle" | "error", detail?: string): void {
    const at = new Date().toISOString();
    const label = runtimeActivityFallbackLabel(runtimePresentation);
    const stored = { phase, label, at, runtimePresentation, ...(detail === undefined ? {} : { detail }) };
    this.activities.set(session.sessionId, stored);
    const activity: SessionActivity = { sessionId: session.sessionId, ...stored };
    this.workspaceActivity?.applySessionActivity(session.sessionManager.getCwd(), activity);
    this.events.publish(session.sessionId, { type: "activity.update", activity });
    this.events.publishGlobal({ type: "activity.update", activity });
    this.observeUnreadActivityState(session);
  }

  private async refreshActivityMarker(session: PiAgentSession): Promise<void> {
    if (this.active.get(session.sessionId)?.runtime.session !== session) return;
    const previous = this.activityMarker.isActiveElsewhere(session.sessionFile);
    await this.activityMarker.refresh(session.sessionFile, this.hasActiveWork(session));
    if (this.active.get(session.sessionId)?.runtime.session === session
      && previous !== this.activityMarker.isActiveElsewhere(session.sessionFile)) {
      this.publishStatus(session);
    }
  }

  private interventionRequired(session: PiAgentSession): boolean {
    return this.interventionStates.get(session)
      ?? sessionInterventionRequired(session.sessionManager.getEntries?.() ?? session.sessionManager.getBranch());
  }

  private statusInterventionRequired(session: PiAgentSession): boolean {
    return this.interventionRequired(session) || this.pendingExtensionDialogStore.pendingDialogs(session.sessionId).length > 0;
  }

  private setInterventionRequired(session: PiAgentSession, required: boolean): void {
    const previous = this.interventionRequired(session);
    if (previous === required) return;
    if (session.sessionManager.appendCustomEntry === undefined) throw new Error("Session manager cannot persist intervention state");
    // Update before append: the SDK emits entry_appended synchronously.
    this.interventionStates.set(session, required);
    try {
      session.sessionManager.appendCustomEntry(SESSION_INTERVENTION_CUSTOM_TYPE, { version: 1, required });
    } catch (error: unknown) {
      this.interventionStates.set(session, previous);
      throw error;
    }
  }

  private publishStatus(session: PiAgentSession): void {
    void this.refreshActivityMarker(session);
    const status = this.statusFromSession(session);
    this.clearStaleActiveActivity(session);
    this.workspaceActivity?.applySessionStatus(session.sessionManager.getCwd(), status);
    this.events.publish(session.sessionId, { type: "status.update", status });
    this.events.publishGlobal({ type: "status.update", status });
    this.observeUnreadActivityState(session);
  }

  private clearStaleActiveActivity(session: PiAgentSession): void {
    const current = this.activities.get(session.sessionId);
    if (current?.phase !== "active" || this.hasActiveWork(session)) return;
    const at = new Date().toISOString();
    const stored = { phase: "idle" as const, label: "idle", at, runtimePresentation: { kind: "idle" } as const };
    this.activities.set(session.sessionId, stored);
    const activity = { sessionId: session.sessionId, ...stored };
    this.events.publish(session.sessionId, { type: "activity.update", activity });
    this.events.publishGlobal({ type: "activity.update", activity });
  }

  private reconcileRuntimeMessageCount(session: PiAgentSession): number {
    const count = transcriptMessageCount(session.sessionManager.getBranch());
    this.runtimeMessageCounts.set(session, count);
    return count;
  }

  private runtimeMessageCount(session: PiAgentSession): number {
    return this.runtimeMessageCounts.get(session) ?? this.reconcileRuntimeMessageCount(session);
  }

  private snapshotMessageCount(branch: readonly unknown[]): number {
    // The gateway reuses immutable disk snapshots until the file changes.
    // Keep disk counts separate: an idle runtime may lag external appends.
    const cached = this.snapshotMessageCounts.get(branch);
    if (cached !== undefined) return cached;
    const count = transcriptMessageCount(branch);
    this.snapshotMessageCounts.set(branch, count);
    return count;
  }

  // session.messages is the compacted model context, not the browser transcript.
  private statusFromSession(session: PiAgentSession, messageCount = this.runtimeMessageCount(session)): ClientSessionStatus {
    const stats = this.statistics.read(session);
    const model = session.model === undefined ? undefined : modelToClientModel(session.model);
    const contextUsage = stats.contextUsage;
    const warnings = this.warningsForSession(session);
    const pendingDialogs = this.pendingExtensionDialogStore.pendingDialogs(session.sessionId);
    const suggestedInput = this.suggestedInputs.get(session.sessionId);
    const queuedMessages = this.queuedMessages(session);
    const queueMessageActionsUnavailable = this.queueCompatibility.reason(session);
    const lastAgentProgressAt = this.lastAgentProgressTimes.get(session);
    return {
      sessionId: session.sessionId,
      persisted: sessionFileExists(session.sessionFile),
      recentlyActiveElsewhere: this.activityMarker.isActiveElsewhere(session.sessionFile),
      interventionRequired: this.interventionRequired(session) || pendingDialogs.length > 0,
      ...(model === undefined ? {} : { model }),
      thinkingLevel: session.thinkingLevel,
      isStreaming: session.isStreaming,
      ...(lastAgentProgressAt === undefined ? {} : { lastAgentProgressAt }),
      isCompacting: session.isCompacting,
      isBashRunning: session.isBashRunning,
      pendingMessageCount: this.pendingMessageCount(session),
      queuedMessages,
      ...(queueMessageActionsUnavailable === undefined ? {} : { queueMessageActionsUnavailable }),
      messageCount,
      tokens: stats.tokens,
      cost: stats.cost,
      ...(contextUsage === undefined ? {} : { contextUsage }),
      ...(warnings.length === 0 ? {} : { warnings }),
      ...(pendingDialogs.length === 0 ? {} : { pendingDialogs }),
      ...(suggestedInput === undefined ? {} : { suggestedInput }),
    };
  }

  /**
   * Compute the live warning set for a session: runtime/resource diagnostics from
   * the active runtime (if any) plus the Anthropic subscription-auth notice. Read
   * fresh on each status publish so a rebuilt runtime or an auth/model change is
   * reflected without caching a stale snapshot.
   */
  private warningsForSession(session: PiAgentSession): SessionWarning[] {
    const runtime = this.active.get(session.sessionId)?.runtime;
    const warnings = runtime === undefined ? [] : collectRuntimeWarnings(runtime);
    const anthropic = anthropicSubscriptionWarning(session, join(this.agentDir, "auth.json"));
    if (anthropic !== undefined) warnings.push(anthropic);
    return warnings;
  }

  private pendingMessageCount(session: PiAgentSession): number {
    return session.pendingMessageCount + this.compactionQueuedMessages(session.sessionId).length;
  }

  private compactionQueuedMessages(sessionId: string): readonly QueuedPrompt[] {
    return this.compactionPromptQueues.get(sessionId) ?? [];
  }

  private queuedMessages(session: PiAgentSession): ClientSessionStatus["queuedMessages"] {
    const held = this.compactionQueuedMessages(session.sessionId);
    return this.queueCompatibility.inspect(session,
      () => queuedMessagesFromSession(session, held),
      () => queuedMessagesFromSession(session, held, false));
  }

  private hasQueuedMessageText(session: PiAgentSession, text: string): boolean {
    return this.queuedMessages(session).some((message) => message.text === text);
  }
}

function previewResponseFromPlan(plan: SessionCleanupPlan): ClientSessionCleanupPreviewResponse {
  return {
    generatedAt: plan.generatedAt,
    thresholds: plan.thresholds,
    projects: plan.projects,
    totals: plan.totals,
    ...(plan.skippedBusySessionIds.length === 0 ? {} : { skippedBusySessionIds: plan.skippedBusySessionIds }),
    ...(plan.skippedPinnedSessionIds === undefined ? {} : { skippedPinnedSessionIds: plan.skippedPinnedSessionIds }),
  };
}

function uniqueBulkSessionRefs(refs: readonly SessionBulkMutationRef[]): SessionBulkMutationRef[] {
  const seen = new Set<string>();
  const unique: SessionBulkMutationRef[] = [];
  for (const ref of refs) {
    const key = `${ref.cwd}\0${ref.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(ref);
  }
  return unique;
}

function bulkRefToSessionRef(ref: SessionBulkMutationRef): PiSessionRef {
  return { id: ref.id, cwd: ref.cwd };
}

function findArchivedRecordForBulkRef(records: readonly ArchivedSessionRecord[], ref: SessionBulkMutationRef): ArchivedSessionRecord | undefined {
  return records.find((record) => record.cwd === ref.cwd && record.sessionId === ref.id);
}

function uniqueStrings(values: readonly string[]): string[] {
  return [...new Set(values)];
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function modelToClientModel(model: PiAgentSession["model"]): ClientSessionModel {
  if (model === undefined) return {};
  const name = getString(model, "name");
  const reasoning = getProperty(model, "reasoning");
  return {
    provider: model.provider,
    id: model.id,
    ...(name === undefined ? {} : { name }),
    contextWindow: model.contextWindow,
    ...(reasoning === undefined ? {} : { reasoning }),
  };
}

/** The scope source pi's enabled-id precedence reads from: live scope, settings patterns, runtime catalog. */
function sessionScopeSource(session: PiAgentSession): { settingsManager: PiAgentSession["settingsManager"]; modelRuntime: PiAgentSession["modelRuntime"]; scopedModels: PiAgentSession["scopedModels"] } {
  return { settingsManager: session.settingsManager, modelRuntime: session.modelRuntime, scopedModels: session.scopedModels };
}

function catalogEntryToClientModel(entry: EnabledModelCatalogEntry<AgentModel>, editable = true): ClientSessionModelCatalogEntry {
  return {
    ...modelToClientModel(entry.model),
    provider: entry.model.provider,
    id: entry.model.id,
    enabled: entry.enabled,
    catalogIndex: entry.catalogIndex,
    ...(editable ? {} : { editable: false }),
  };
}

function notificationIdentityForSession(session: PiAgentSession): { sessionId: string; cwd: string } {
  return {
    sessionId: session.sessionId,
    cwd: canonicalizeStoredCwd(session.sessionManager.getCwd()),
  };
}

function metadataFromActiveSession(session: PiAgentSession): SessionUiMetadata | undefined {
  return readSessionUiMetadata(session.sessionManager.getEntries?.() ?? session.sessionManager.getBranch());
}

function clientSessionFromActiveSession(session: PiAgentSession): ClientSession {
  const header = session.sessionManager.getHeader?.();
  const created = header?.timestamp ?? new Date().toISOString();
  const metadata = metadataFromActiveSession(session);
  return {
    id: session.sessionId,
    path: session.sessionFile ?? "",
    cwd: session.sessionManager.getCwd(),
    persisted: sessionFileExists(session.sessionFile),
    created,
    modified: created,
    messageCount: transcriptMessageCount(session.sessionManager.getBranch()),
    firstMessage: "",
    ...(metadata === undefined ? {} : { metadata }),
    ...(session.sessionName === undefined ? {} : { name: session.sessionName }),
    ...(header?.parentSession === undefined ? {} : { parentSessionPath: header.parentSession }),
  };
}

function clientSessionFromListEntry(session: PiSessionListEntry): ClientSession {
  return {
    id: session.id,
    path: session.path,
    cwd: session.cwd,
    persisted: true,
    ...(session.agentSubsession === true ? { agentSubsession: true } : {}),
    ...(session.metadata === undefined ? {} : { metadata: requireSessionUiMetadata(session.metadata) }),
    ...(session.name === undefined ? {} : { name: session.name }),
    created: session.created.toISOString(),
    modified: session.modified.toISOString(),
    messageCount: session.messageCount,
    firstMessage: clientSessionFirstMessagePreview(session.firstMessage),
    ...(session.interventionRequired === true ? { interventionRequired: true } : {}),
    ...(session.parentSessionPath === undefined ? {} : { parentSessionPath: session.parentSessionPath }),
  };
}

function archiveInputFromListEntry(session: PiSessionListEntry): ArchiveSessionInput {
  return {
    sessionId: session.id,
    cwd: session.cwd,
    path: session.path,
    created: session.created.toISOString(),
    modified: session.modified.toISOString(),
    messageCount: session.messageCount,
    firstMessage: session.firstMessage,
    ...(session.agentSubsession === true ? { agentSubsession: true } : {}),
    ...(session.metadata === undefined ? {} : { metadata: session.metadata }),
    ...(session.name === undefined ? {} : { name: session.name }),
    ...(session.parentSessionPath === undefined ? {} : { parentSessionPath: session.parentSessionPath }),
  };
}

function archiveInputFromActiveSession(session: PiAgentSession): ArchiveSessionInput {
  const sessionFile = session.sessionFile;
  if (sessionFile === undefined || sessionFile === "") throw new Error("Session is not persisted");
  const parentSessionPath = session.sessionManager.getHeader?.()?.parentSession;
  const metadata = metadataFromActiveSession(session);
  return {
    sessionId: session.sessionId,
    cwd: session.sessionManager.getCwd(),
    path: sessionFile,
    created: new Date().toISOString(),
    modified: new Date().toISOString(),
    messageCount: transcriptMessageCount(session.sessionManager.getBranch()),
    firstMessage: "",
    ...(metadata === undefined ? {} : { metadata }),
    ...(session.sessionName === undefined ? {} : { name: session.sessionName }),
    ...(parentSessionPath === undefined ? {} : { parentSessionPath }),
  };
}

function archiveCandidateFromListEntry(session: PiSessionListEntry): WorkspaceArchiveCandidate {
  return {
    id: session.id,
    path: session.path,
    cwd: session.cwd,
    archived: false,
    listEntry: session,
    ...(session.parentSessionPath === undefined ? {} : { parentSessionPath: session.parentSessionPath }),
  };
}

function archiveCandidateFromArchivedRecord(record: ArchivedSessionRecord, fallback: PiSessionListEntry | undefined): WorkspaceArchiveCandidate | undefined {
  const path = record.originalPath ?? fallback?.path;
  if (path === undefined) return undefined;
  const parentSessionPath = record.parentSessionPath ?? fallback?.parentSessionPath;
  return {
    id: record.sessionId,
    path,
    cwd: record.cwd,
    archived: true,
    ...(record.archivePath === undefined ? {} : { archivePath: record.archivePath }),
    ...(fallback === undefined ? {} : { listEntry: fallback }),
    ...(parentSessionPath === undefined ? {} : { parentSessionPath }),
  };
}

function archiveCandidateFromActiveSession(session: PiAgentSession, archived: boolean): WorkspaceArchiveCandidate {
  const sessionFile = session.sessionFile;
  if (sessionFile === undefined || sessionFile === "") throw new Error("Session is not persisted");
  const parentSessionPath = session.sessionManager.getHeader?.()?.parentSession;
  return {
    id: session.sessionId,
    path: sessionFile,
    cwd: session.sessionManager.getCwd(),
    archived,
    activeSession: session,
    ...(parentSessionPath === undefined ? {} : { parentSessionPath }),
  };
}

interface ArchiveSource {
  /** The listed transcript to archive: the original, otherwise the archive copy. */
  listing: PiSessionListEntry | undefined;
  /** Indexed, but the original is still listed; the store finishes cleanup or reports a conflict. */
  cleanupPending: boolean;
}

/**
 * Select the transcript that archival of one session ID acts on. Session IDs
 * must be unique: refuse and name the files rather than choose a copy. The
 * indexed archive copy is not a duplicate, a recorded original must be the
 * remaining file, and an open runtime must use that file or the archive copy.
 * Records without an original path are only checked for uniqueness.
 */
function resolveArchiveSource(
  sessionId: string,
  listings: readonly PiSessionListEntry[],
  record: ArchivedSessionRecord | undefined,
  runtimeFile: string | undefined,
): ArchiveSource {
  const archivePath = record?.archivePath;
  const isArchiveCopy = (path: string): boolean => archivePath !== undefined && sessionPathsEqual(path, archivePath);
  const originals = listings.filter((listing) => !isArchiveCopy(listing.path));
  const runtime = nonEmptyString(runtimeFile);
  const paths: string[] = [];
  for (const path of [record?.originalPath, ...originals.map((listing) => listing.path), runtime !== undefined && !isArchiveCopy(runtime) ? runtime : undefined]) {
    if (path !== undefined && !paths.some((known) => sessionPathsEqual(known, path))) paths.push(path);
  }
  if (paths.length > 1) {
    throw new Error(`Cannot archive: more than one transcript has session ID ${sessionId} (${paths.join(", ")}). Session IDs must be unique, so nothing was archived. Move the extra copy out of the sessions folder, then retry.`);
  }
  return {
    listing: originals[0] ?? listings[0],
    cleanupPending: record?.originalPath !== undefined && archivePath !== undefined && !isArchiveCopy(record.originalPath) && originals.length > 0,
  };
}

function archiveInputFromCandidate(candidate: WorkspaceArchiveCandidate): ArchiveSessionInput {
  if (candidate.listEntry !== undefined) return archiveInputFromListEntry(candidate.listEntry);
  if (candidate.activeSession !== undefined) return archiveInputFromActiveSession(candidate.activeSession);
  throw new Error(`Session is not available for archiving: ${candidate.id}`);
}

function sessionHasActiveWork(session: PiAgentSession, extraQueuedMessageCount = 0): boolean {
  return session.isStreaming || session.isCompacting || session.isBashRunning || session.pendingMessageCount + extraQueuedMessageCount > 0;
}

function clientSessionFromArchivedRecord(record: ArchivedSessionRecord, fallback: PiSessionListEntry | undefined): ClientSession | undefined {
  const path = record.originalPath ?? fallback?.path;
  const created = record.created ?? fallback?.created.toISOString();
  const modified = record.modified ?? fallback?.modified.toISOString();
  const messageCount = record.messageCount ?? fallback?.messageCount;
  const firstMessage = record.firstMessage ?? fallback?.firstMessage;
  if (path === undefined || created === undefined || modified === undefined || messageCount === undefined || firstMessage === undefined) return undefined;
  const name = record.name ?? fallback?.name;
  const metadata = record.metadata ?? fallback?.metadata;
  const parentSessionPath = record.parentSessionPath ?? fallback?.parentSessionPath;
  return {
    id: record.sessionId,
    path,
    cwd: record.cwd,
    ...(metadata === undefined ? {} : { metadata: requireSessionUiMetadata(metadata) }),
    ...(name === undefined ? {} : { name }),
    created,
    modified,
    messageCount,
    firstMessage: clientSessionFirstMessagePreview(firstMessage),
    ...(record.agentSubsession === true ? { agentSubsession: true } : {}),
    ...(parentSessionPath === undefined ? {} : { parentSessionPath }),
    archived: true,
    archivedAt: record.archivedAt,
  };
}

function addSessionName(names: Set<string>, name: string | undefined): void {
  const trimmed = name?.replace(/\s+/g, " ").trim();
  if (trimmed !== undefined && trimmed !== "") names.add(trimmed);
}

function isDefined<T>(value: T | undefined): value is T {
  return value !== undefined;
}

interface TrackedSubsessionSessionIdentity {
  sessionId: string;
  sessionFile: string | undefined;
  sessionManager: PiSessionManager;
  cwd: string;
}

/**
 * Resolve the delegation capability from server-owned, persisted session
 * provenance. A copied marker is not enough: the child header and reciprocal
 * parent link must identify the exact same session files.
 */
export async function sessionAllowsDelegationTools(
  sessionManager: PiSessionManager,
  managers: Pick<PiSessionManagerGateway, "open">,
): Promise<boolean> {
  const trackedLink = await verifiedTrackedSubsessionLink(managers, {
    sessionId: sessionManager.getSessionId(),
    sessionFile: sessionManager.getSessionFile(),
    sessionManager,
    cwd: sessionManager.getCwd(),
  });
  return trackedLink === undefined;
}

async function verifiedTrackedSubsessionLink(
  managers: Pick<PiSessionManagerGateway, "open">,
  session: TrackedSubsessionSessionIdentity,
): Promise<TrackedSubsessionLink | undefined> {
  // Child markers are only hints; the current child header and reciprocal
  // parent custom link must agree on the exact ids and files before relinking.
  const entries = session.sessionManager.getEntries?.() ?? session.sessionManager.getBranch();
  let marker: PersistedChildSubsessionLink | undefined;
  for (const entry of entries) {
    const parsed = parsePersistedChildSubsessionLink(entry);
    if (parsed?.spawnedSessionId === session.sessionId) marker = parsed;
  }
  if (marker === undefined) return undefined;

  const childSessionFile = nonEmptyString(session.sessionFile);
  if (childSessionFile === undefined) return undefined;
  const childHeader = await readSessionHeaderSummary(childSessionFile);
  if (childHeader?.id !== session.sessionId) return undefined;
  const parentSessionFile = nonEmptyString(childHeader.parentSession);
  if (parentSessionFile === undefined) return undefined;
  const parentHeader = await readSessionHeaderSummary(parentSessionFile);
  if (parentHeader?.id !== marker.spawnedBySessionId) return undefined;

  const parentLink = findReciprocalParentSubsessionLink(
    managers,
    parentSessionFile,
    marker.spawnedBySessionId,
    session.sessionId,
    childSessionFile,
  );
  if (parentLink === undefined) return undefined;
  return {
    parentSessionId: marker.spawnedBySessionId,
    childSessionId: session.sessionId,
    childSessionFile,
    parentSessionFile,
    cwd: parentLink.cwd ?? session.cwd,
  };
}

function findReciprocalParentSubsessionLink(
  managers: Pick<PiSessionManagerGateway, "open">,
  parentSessionFile: string,
  parentSessionId: string,
  childSessionId: string,
  childSessionFile: string,
): PersistedParentSubsessionLink | undefined {
  let parentManager: PiSessionManager;
  try {
    parentManager = managers.open(parentSessionFile);
  } catch {
    return undefined;
  }
  const entries = parentManager.getEntries?.() ?? parentManager.getBranch();
  for (const entry of entries) {
    const link = parsePersistedParentSubsessionLink(entry);
    if (link === undefined) continue;
    if (link.spawnedBySessionId !== parentSessionId || link.spawnedSessionId !== childSessionId) continue;
    if (link.spawnedSessionFile === undefined || !sessionPathsEqual(link.spawnedSessionFile, childSessionFile)) continue;
    return link;
  }
  return undefined;
}

function trackedSubsessionLinkFromParentLink(parentSessionId: string, link: PersistedParentSubsessionLink, parentSessionFile: string): TrackedSubsessionLink {
  return {
    parentSessionId,
    childSessionId: link.spawnedSessionId,
    ...(link.spawnedSessionFile === undefined ? {} : { childSessionFile: link.spawnedSessionFile }),
    parentSessionFile,
    ...(link.cwd === undefined ? {} : { cwd: link.cwd }),
  };
}

function persistedParentSubsessionLinkData(link: TrackedSubsessionLink): Record<string, unknown> {
  return {
    version: 1,
    spawnedBySessionId: link.parentSessionId,
    spawnedSessionId: link.childSessionId,
    ...(link.childSessionFile === undefined ? {} : { spawnedSessionFile: link.childSessionFile }),
    ...(link.cwd === undefined ? {} : { cwd: link.cwd }),
  };
}

function persistedChildSubsessionLinkData(parentSessionId: string, childSessionId: string): Record<string, unknown> {
  return {
    version: 1,
    spawnedBySessionId: parentSessionId,
    spawnedSessionId: childSessionId,
  };
}

function nonEmptyString(value: string | undefined): string | undefined {
  return value === undefined || value === "" ? undefined : value;
}

function subsessionHydratedParentKey(parentSessionId: string, parentSessionFile: string | undefined): string {
  return `${parentSessionId}\0${parentSessionFile ?? ""}`;
}

function sessionPathsEqual(a: string, b: string): boolean {
  return cwdPathsEqual(a, b);
}

function sessionFileExists(sessionFile: string | undefined): sessionFile is string {
  if (sessionFile === undefined || sessionFile === "") return false;
  try {
    return statSync(sessionFile).isFile();
  } catch {
    return false;
  }
}

function sessionFileMatches(session: PiAgentSession, expectedSessionFile: string | undefined): boolean {
  const sessionFile = nonEmptyString(session.sessionFile);
  return sessionFile !== undefined && expectedSessionFile !== undefined && sessionPathsEqual(sessionFile, expectedSessionFile);
}

function activeSessionFileMatches(active: ActiveSession<PiSessionRuntime>, expectedSessionFile: string | undefined): boolean {
  return sessionFileMatches(active.runtime.session, expectedSessionFile);
}

function trackedLinkParentFileMatches(link: TrackedSubsessionLink, parentSessionFile: string): boolean {
  return link.parentSessionFile !== undefined && sessionPathsEqual(link.parentSessionFile, parentSessionFile);
}

async function sessionFileHeaderMatches(sessionFile: string, expected: { sessionId: string; parentSessionFile?: string | undefined }): Promise<boolean> {
  const header = await readSessionHeaderSummary(sessionFile);
  if (header?.id !== expected.sessionId) return false;
  if (expected.parentSessionFile === undefined) return true;
  return header.parentSession !== undefined && sessionPathsEqual(header.parentSession, expected.parentSessionFile);
}

async function clearParentSession(sessionFile: string): Promise<void> {
  const content = await readFile(sessionFile, "utf8");
  const newlineIndex = content.indexOf("\n");
  const firstLine = newlineIndex === -1 ? content : content.slice(0, newlineIndex);
  const rest = newlineIndex === -1 ? "" : content.slice(newlineIndex);
  const header: unknown = JSON.parse(firstLine);
  if (!isRecord(header) || header["type"] !== "session") throw new Error("Invalid session file header");
  if (header["parentSession"] === undefined) return;
  delete header["parentSession"];
  await writeFile(sessionFile, `${JSON.stringify(header)}${rest}`, "utf8");
}

function clearParentSessionHeader(sessionManager: PiSessionManager): void {
  const header = sessionManager.getHeader?.();
  if (header !== undefined && header !== null) delete header.parentSession;
}

function clearSessionQueue(session: PiAgentSession): void {
  session.clearQueue();
}

function queuedMessagesFromSession(session: PiAgentSession, extraQueuedMessages: readonly QueuedPrompt[] = [], inspectSdk = true): ClientSessionStatus["queuedMessages"] {
  const texts = inspectSdk
    ? { steer: mutableTextMirror(session.getSteeringMessages()), followUp: mutableTextMirror(session.getFollowUpMessages()) }
    : { steer: publicQueueTexts(() => session.getSteeringMessages()), followUp: publicQueueTexts(() => session.getFollowUpMessages()) };
  const attachmentCounts: Record<QueuedPromptKind, number[]> = { steer: [], followUp: [] };
  if (inspectSdk && (texts.steer.length > 0 || texts.followUp.length > 0 || extraQueuedMessages.length > 0)) {
    const queues = snapshotAgentQueues(mutableQueueAgent(session.agent));
    for (const kind of ["steer", "followUp"] as const) {
      attachmentCounts[kind] = queuedMessageAttachmentCounts(queues[kind], texts[kind]);
    }
  }
  return (["steer", "followUp"] as const).flatMap((kind) => [
    ...texts[kind].map((text, index) => ({ kind, text, ...queuedAttachmentMetadata(attachmentCounts[kind][index] ?? 0) })),
    ...extraQueuedMessages.filter((message) => message.kind === kind).map((prompt) => ({
      kind, text: prompt.text,
      ...queuedAttachmentMetadata(prompt.message === undefined ? prompt.images?.length ?? 0 : queuedMessageAttachmentCount(prompt.message)),
    })),
  ]);
}

/** Degraded status still uses public text getters where their values are usable. */
function publicQueueTexts(read: () => readonly string[]): string[] {
  try {
    const value: unknown = read();
    return Array.isArray(value) ? value.filter((text: unknown): text is string => typeof text === "string") : [];
  } catch { return []; } // The compatibility guard already records the original failure.
}

function queuedAttachmentMetadata(attachmentCount: number): { hasAttachments?: boolean; attachmentCount?: number } {
  return attachmentCount > 0 ? { hasAttachments: true, attachmentCount } : {};
}

function userTextMessage(text: string): { role: "user"; content: string } {
  return { role: "user", content: text };
}

/**
 * Build the optimistic user message echoed to clients. When images are present
 * we mirror pi's content-array shape (`[{type:"text"}, {type:"image"}, ...]`) so
 * the local echo matches what pi persists in the session branch.
 */
function userMessage(text: string, images: ImageContent[]): { role: "user"; content: string | (ImageContent | { type: "text"; text: string })[] } {
  if (images.length === 0) return userTextMessage(text);
  const content: (ImageContent | { type: "text"; text: string })[] = [];
  if (text !== "") content.push({ type: "text", text });
  content.push(...images);
  return { role: "user", content };
}

function buildPromptOptions(behavior: QueuedPromptKind | undefined, images: ImageContent[]): { streamingBehavior?: "steer" | "followUp"; images?: ImageContent[] } | undefined {
  const options: { streamingBehavior?: "steer" | "followUp"; images?: ImageContent[] } = {};
  if (behavior !== undefined) options.streamingBehavior = behavior;
  if (images.length > 0) options.images = images;
  return Object.keys(options).length > 0 ? options : undefined;
}

function historyMessages(session: PiAgentSession): unknown[] {
  return historyMessagesFromEntries(session.sessionManager.getBranch());
}

function transcriptMessageCount(entries: readonly unknown[]): number {
  let count = 0;
  for (const entry of entries) {
    if (isRecord(entry) && entry["type"] === "message") count += 1;
  }
  return count;
}

function activeEditableTreeTargetParentId(
  manager: PiSessionManager,
  targetId: string,
  activeLeafId: string | null,
): string | null | undefined {
  if (activeLeafId !== targetId) return undefined;
  const entry = manager.getBranch().at(-1);
  if (!isRecord(entry) || entry["id"] !== targetId) return undefined;
  const isUserMessage = entry["type"] === "message"
    && isRecord(entry["message"])
    && entry["message"]["role"] === "user";
  if (!isUserMessage && entry["type"] !== "custom_message") return undefined;
  const parentId = entry["parentId"];
  if (parentId === targetId) return undefined;
  return parentId === null || typeof parentId === "string" ? parentId : undefined;
}

/**
 * Anchor the native leaf movement before Pi rebuilds context and emits
 * session_tree, so a failed append can restore the old leaf without a second
 * navigation. Pi edits custom messages from their parent; remap that movement
 * when the shortcut is retaining one. The caller excludes branch summaries.
 */
async function navigateTreeWithCheckpoint(
  manager: PiSessionManager,
  navigate: () => ReturnType<NonNullable<PiAgentSession["navigateTree"]>>,
  custom: { id: string; parentId: unknown } | undefined,
  anchor: (() => void) | undefined,
): ReturnType<NonNullable<PiAgentSession["navigateTree"]>> {
  if (custom !== undefined && custom.parentId !== null && typeof custom.parentId !== "string") {
    throw new Error("This checkpoint has no valid history parent");
  }
  // oxlint-disable-next-line typescript/unbound-method -- Restore exact identities; calls below explicitly bind the manager.
  const { branch, resetLeaf } = manager;
  let pending = true;
  const restore = () => {
    if (!pending) return;
    pending = false;
    manager.branch = branch;
    manager.resetLeaf = resetLeaf;
  };
  const moveLeaf = (leafId: string | null) => {
    restore();
    const previousLeafId = manager.getLeafId();
    setSessionTreeLeaf(manager, leafId === custom?.parentId ? custom.id : leafId);
    try {
      anchor?.();
    } catch (error: unknown) {
      setSessionTreeLeaf(manager, previousLeafId);
      throw error;
    }
  };
  try {
    manager.branch = moveLeaf;
    manager.resetLeaf = () => { moveLeaf(null); };
    const result = await navigate();
    if (result.cancelled || custom === undefined) return result;
    // The retained notice is context, not text to restore into the editor.
    const { editorText, ...retainedResult } = result;
    void editorText;
    return retainedResult;
  } finally {
    restore();
  }
}

function setSessionTreeLeaf(manager: PiSessionManager, leafId: string | null): void {
  if (leafId === null) manager.resetLeaf();
  else manager.branch(leafId);
}

function historyFileRevision(path: string): BigIntStats | undefined {
  return statSync(path, { bigint: true, throwIfNoEntry: false });
}

function sameHistoryFileRevision(a: BigIntStats | undefined, b: BigIntStats | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  return a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
}

function historyFileMatchesRuntime(path: string, before: BigIntStats | undefined, entryCount: number | undefined, entries: readonly unknown[] | undefined): boolean {
  const after = historyFileRevision(path);
  if (sameHistoryFileRevision(before, after)) return true;
  if (before === undefined || after === undefined || before.dev !== after.dev || before.ino !== after.ino
    || entryCount === undefined || entries === undefined || entryCount >= entries.length) return false;

  // Compare only the new JSONL bytes. Matching the tip alone would miss an
  // external append immediately followed by an append from this runtime.
  const expected = Buffer.from(entries.slice(entryCount).map((entry) => `${JSON.stringify(entry)}\n`).join(""));
  if (after.size - before.size !== BigInt(expected.length)) return false;
  const fd = openSync(path, "r");
  try {
    const actual = Buffer.alloc(expected.length);
    let offset = 0;
    while (offset < actual.length) {
      const count = readSync(fd, actual, offset, actual.length - offset, before.size + BigInt(offset));
      if (count === 0) return false;
      offset += count;
    }
    return actual.equals(expected) && sameHistoryFileRevision(after, historyFileRevision(path));
  } finally {
    closeSync(fd);
  }
}

function entryIdOf(entry: unknown): string | undefined {
  return isRecord(entry) && typeof entry["id"] === "string" ? entry["id"] : undefined;
}

function transcriptBranchIncludesEntry(entries: readonly unknown[], entryId: string): boolean {
  return entries.some((entry) => isRecord(entry) && entry["id"] === entryId);
}

/** custom entry type used to persist parent -> child subsession links outside LLM context. */
const SUBSESSION_LINK_CUSTOM_TYPE = "pi-web.subsession.link";

/** custom entry type used to mark a child as created by spawn_subsession. */
const SUBSESSION_CHILD_LINK_CUSTOM_TYPE = "pi-web.subsession.spawned";

/** A filtered read is a receipt only when it contains the complete latest final text. */
function transcriptReturnsFinalOutput(messages: readonly unknown[], view: TranscriptView, finalText: string): boolean {
  if (finalText === "") return false;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const text = finalAssistantText([messages[index]]);
    if (text === "") continue;
    const entry = view.entries.find((candidate) => candidate.index === index && candidate.role === "assistant");
    if (entry === undefined || text !== finalText) return false;
    const texts = entry.parts.filter((part) => part.kind === "text");
    return texts.every((part) => part.truncated === undefined)
      && texts.map((part) => part.text).join("\n").trim() === finalText.trim();
  }
  return false;
}

/** Most recent assistant text from a history message list, or "" if none. */
function finalAssistantText(messages: readonly unknown[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (!isRecord(message) || message["role"] !== "assistant") continue;
    const content = message["content"];
    if (typeof content === "string") return content;
    if (!Array.isArray(content)) continue;
    const texts: string[] = [];
    for (const part of content) {
      if (isRecord(part) && part["type"] === "text" && typeof part["text"] === "string") texts.push(part["text"]);
    }
    if (texts.length > 0) return texts.join("\n").trim();
  }
  return "";
}

function annotateAssistantStreamId(message: unknown, streamId?: string): unknown {
  return streamId !== undefined && getString(message, "role") === "assistant" && isRecord(message)
    ? { ...message, streamId }
    : message;
}

function toClientEvent(event: unknown, thinkingLevel?: string, streamId?: string): SessionUiEvent {
  const eventType = getString(event, "type");
  // Nested execution belongs to the parent tool result, not a durable message.
  // Do not create standalone transcript rows that disappear on reconnect.
  if (getString(event, "parentToolCallId") !== undefined && eventType?.startsWith("tool_execution_") === true) {
    return { type: "pi.event", eventType };
  }
  if (eventType === "message_start" && getString(getProperty(event, "message"), "role") === "assistant") {
    return {
      type: "assistant.start",
      message: annotateAssistantStreamId(
        annotateAssistantThinkingLevel(projectBrowserMessage(getProperty(event, "message")), thinkingLevel), streamId,
      ),
    };
  }
  const streamIdentity = streamId === undefined ? {} : { streamId };
  const assistantMessageEvent = getProperty(event, "assistantMessageEvent");
  if (eventType === "message_update" && getString(assistantMessageEvent, "type") === "text_delta") {
    return { type: "assistant.delta", text: getString(assistantMessageEvent, "delta") ?? "", ...streamIdentity };
  }
  if (eventType === "message_update" && getString(assistantMessageEvent, "type") === "thinking_delta") {
    return { type: "assistant.thinking.delta", text: getString(assistantMessageEvent, "delta") ?? "", ...streamIdentity };
  }
  if (eventType === "tool_execution_start") {
    const args = getProperty(event, "args");
    return { type: "tool.start", toolName: getString(event, "toolName") ?? "", toolCallId: getString(event, "toolCallId") ?? "", summary: summarizeToolArgs(args), args };
  }
  if (eventType === "tool_execution_update") {
    const partialResult = getProperty(event, "partialResult");
    return { type: "tool.update", toolName: getString(event, "toolName") ?? "", toolCallId: getString(event, "toolCallId") ?? "", text: stringifyToolResult(partialResult), content: toolResultContent(partialResult), details: toolResultDetails(partialResult) };
  }
  if (eventType === "tool_execution_end") {
    const result = getProperty(event, "result");
    return { type: "tool.end", toolName: getString(event, "toolName") ?? "", toolCallId: getString(event, "toolCallId") ?? "", text: stringifyToolResult(result), content: toolResultContent(result), details: toolResultDetails(result), isError: getBoolean(event, "isError") === true };
  }
  if (eventType === "entry_appended") {
    // Boundary drafts do not emit message_end. Use the same raw-history
    // projection as reconnects: context edits must not rewrite the transcript.
    const [message] = historyMessagesFromEntries([getProperty(event, "entry")]);
    if (message !== undefined) return { type: "message.append", message };
  }
  if (eventType === "agent_start") return { type: "agent.start" };
  if (eventType === "agent_end") return { type: "agent.end" };
  if (eventType === "message_end") {
    const message = getProperty(event, "message");
    if (message === undefined || (getString(message, "role") === "custom" && getBoolean(message, "display") !== true)) {
      return { type: "message.end" };
    }
    return { type: "message.end", message: annotateAssistantStreamId(annotateAssistantThinkingLevel(message, thinkingLevel), streamId) };
  }
  return { type: "pi.event", eventType: eventType ?? "unknown" };
}

function summarizeToolArgs(args: unknown): string {
  if (!isRecord(args)) return stringifyPrimitive(args);
  const command = getString(args, "command");
  if (command !== undefined) return command;
  const path = getString(args, "path");
  if (path !== undefined) return path;
  if (typeof args["oldText"] === "string" && typeof args["newText"] === "string") return "edit text replacement";
  const edits = args["edits"];
  if (Array.isArray(edits)) return `${String(edits.length)} edit${edits.length === 1 ? "" : "s"}`;
  const entries = Object.entries(args).filter(([, value]) => value != null).slice(0, 3);
  return entries.map(([key, value]) => `${key}: ${shortToolValue(value)}`).join(" · ");
}

function shortToolValue(value: unknown): string {
  if (typeof value === "string") return value.length > 80 ? `${value.slice(0, 77)}…` : value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) return `${String(value.length)} item${value.length === 1 ? "" : "s"}`;
  if (typeof value === "object" && value !== null) return "object";
  return "";
}

function toolResultContent(result: unknown): unknown {
  if (isRecord(result)) {
    const content = getProperty(result, "content");
    if (content !== undefined) return content;
    const text = getString(result, "text") ?? getString(result, "output");
    if (text !== undefined) return [{ type: "text", text }];
  }
  if (typeof result === "string") return [{ type: "text", text: result }];
  return result;
}

function toolResultDetails(result: unknown): unknown {
  return isRecord(result) ? getProperty(result, "details") : undefined;
}

function stringifyToolResult(result: unknown): string {
  if (typeof result === "string") return result;
  if (Array.isArray(result)) return result.map(stringifyToolResult).filter((text) => text !== "").join("\n");
  if (isRecord(result)) {
    if (getString(result, "type") === "image") return "[image]";
    const text = getString(result, "text") ?? getString(result, "content") ?? getString(result, "output");
    if (text !== undefined) return text;
    const content = getProperty(result, "content");
    if (Array.isArray(content)) return stringifyToolResult(content);
    return JSON.stringify(result, null, 2);
  }
  return stringifyPrimitive(result);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function getProperty(value: unknown, key: string): unknown {
  return isRecord(value) ? value[key] : undefined;
}

function getString(value: unknown, key: string): string | undefined {
  const property = getProperty(value, key);
  return typeof property === "string" ? property : undefined;
}

function getBoolean(value: unknown, key: string): boolean | undefined {
  const property = getProperty(value, key);
  return typeof property === "boolean" ? property : undefined;
}

function stringifyPrimitive(value: unknown): string {
  if (value == null) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") return String(value);
  return "";
}

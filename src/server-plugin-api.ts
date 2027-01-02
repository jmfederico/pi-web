import { isKnownThinkingLevel, type ThinkingLevel } from "./shared/thinkingLevels.js";
import type { ServerNoticePresentation } from "./shared/serverNoticePresentation.js";
export type { ServerNoticePresentation } from "./shared/serverNoticePresentation.js";
export type { TerminalTitlePresentation } from "./shared/terminalTitlePresentation.js";
export { PI_WEB_HOST_SESSION_STATE_CAPABILITY, type PluginSessionStateV1, type PluginSessionStateOptions } from "./shared/pluginSessionStateTypes.js";
export { PI_WEB_HOST_PROJECT_TRUST_CAPABILITY, type PluginProjectTrustV1 } from "./shared/pluginProjectTrustTypes.js";
export {
  SESSION_STATE_CUSTOM_TYPE, SESSION_STATE_RESET_CUSTOM_TYPE, SESSION_STATE_MAX_BYTES,
  createSessionStateData, parseSessionStateEntry, latestSessionStateEntries, readSessionState,
  type SessionStateData, type SessionStateEntry, type SessionStateSnapshot, type SessionStateWrite,
} from "./shared/sessionState.js";

import type {
  PluginBackend,
  JsonObject,
  JsonPrimitive,
  JsonValue,
  PluginCapability,
  PluginCapabilityProvision,
  WorkspaceProviderMetadata,
  WorkspaceRemovalPresentation,
} from "./shared/pluginApiTypes.js";

export type {
  JsonObject,
  JsonPrimitive,
  JsonValue,
  PluginCapability,
  PluginCapabilityProvision,
  WorkspaceProviderMetadata,
  WorkspaceRemovalPresentation,
};

export {
  PI_WEB_HOST_CATALOG_CAPABILITY,
  type PluginCatalogProject,
  type PluginCatalogWorkspace,
  type PluginSessionSnapshot,
  type PluginWorkspaceSelection,
  type PluginSessionSelection,
  type PluginCatalogReadOptions,
  type PluginCatalogSessionListOptions,
  type PluginCatalogV1,
} from "./shared/pluginCatalogTypes.js";

export {
  PI_WEB_HOST_SESSION_LIFECYCLE_CAPABILITY,
  PI_WEB_HOST_SESSION_LIFECYCLE_V2_CAPABILITY,
  type PluginSessionLifecycleV1,
  type PluginSessionLifecycleV2,
  type PluginSessionLifecycleState,
  type PluginSessionLifecycleOptions,
} from "./shared/pluginSessionLifecycleTypes.js";

/** Discover this package's local v5 backend on a hosted pi.events bus.
 * Throws synchronously outside PI WEB or when the paired backend is unavailable.
 * Extensions are trusted in-process code, not a sandbox.
 */
export function createCompanionBackend(
  events: { emit(channel: string, data: unknown): void },
  pluginId: string,
): PluginBackend {
  let backend: PluginBackend | undefined;
  let failure: Error | undefined;
  events.emit("pi-web:companion-backend:discover", {
    pluginId,
    accept: (discover: () => PluginBackend) => {
      try { backend = discover(); } catch (error) { failure = error instanceof Error ? error : new Error(String(error)); }
    },
  });
  if (failure !== undefined) throw failure;
  if (backend === undefined) throw new Error("Companion backend discovery requires a hosted PI WEB event bus");
  return backend;
}

type MaybePromise<T> = T | Promise<T>;

/** Public server entry exported by a package's `serverModule`. */
// oxlint-disable-next-line typescript/no-deprecated -- The host intentionally accepts supported legacy entries.
export type PiWebServerPlugin = LegacyPiWebServerPlugin | PiWebServerPluginV5;

export interface PiWebServerPluginV5 {
  apiVersion: 5;
  name: string;
  requires?: readonly PluginCapability[];
  activate(context: ServerPluginActivationContextV5): MaybePromise<ServerPluginActivationV5>;
}

/** @deprecated Server API v3 remains supported; use PiWebServerPluginV5 for scoped peers. */
export interface LegacyPiWebServerPlugin {
  apiVersion: 3;
  name: string;
  /** Exact capability versions that must be active before this plugin starts. */
  requires?: readonly PluginCapability[];
  activate(context: LegacyServerPluginActivationContext): MaybePromise<LegacyServerPluginActivation>;
}

export type LegacyServerPluginActivationContext = Omit<ServerPluginActivationContextV5, "apiVersion"> & { readonly apiVersion: 3 };
export type LegacyServerPluginActivation = Omit<ServerPluginActivationV5, "peer"> & { peer?: LegacyServerPluginPeer };

/** Backwards-compatible v3 type names. Scoped v5 entry points use the V5 types. */
export type ServerPluginActivationContext = LegacyServerPluginActivationContext;
export type ServerPluginActivation = LegacyServerPluginActivation;
export type ServerPluginPeer = LegacyServerPluginPeer;
export type ServerPluginPeerRequestContext = LegacyServerPluginPeerRequestContext;
export type ServerPluginPeerChannelOpenContext = LegacyServerPluginPeerChannelOpenContext;

/** Host-owned frozen values supplied during server plugin activation. */
export interface ServerPluginActivationContextV5 {
  readonly apiVersion: 5;
  readonly pluginId: string;
  readonly packageRoot: string;
  /** Absolute plugin-specific persistent directory, created by the host before activation. Plugins own all file I/O and data formats. */
  readonly dataDirectory: string;
  readonly logger: ServerPluginLogger;
  readonly settings: JsonObject;
  /** Resolve this plugin's global snapshot plus the registered project's settings snapshot. Settings remain fixed until sessiond restarts. */
  readonly resolveProjectSettings?: (project: ProjectInput, signal: AbortSignal) => Promise<JsonObject>;
  /** Machine-local command used by provider-owned integrations to send a bounded notification to this daemon. */
  readonly workspaceNotifications?: ServerPluginWorkspaceNotifications;
  /** Record a host-attributed application notice when this capability is available. */
  readonly notices?: ServerPluginNoticeReporterV1;
  /**
   * Execute an argv-based command through host-owned output and time bounds.
   * The caller must forward the signal for its current bounded operation.
   * Cancellation requests termination of the process group on POSIX and the direct
   * child on Windows. Rejection does not guarantee that descendants have exited.
   */
  readonly execFile: (request: ServerPluginExecFileRequest) => Promise<ServerPluginExecFileResult>;
  /**
   * Signal for this activation invocation. It is aborted when activation times
   * out or settles and must not be retained for lifetime cleanup.
   */
  readonly signal: AbortSignal;
  /**
   * Signal for the complete plugin lifetime. It is aborted as soon as host
   * ingress quiesces, before bounded disposal begins.
   */
  readonly lifetimeSignal: AbortSignal;
}

export type ServerPluginNoticeSeverity = "info" | "warning" | "error";

/** Browser-visibility selectors, matched only against the selected machine context; each id is at most 512 characters. */
export type ServerPluginNoticeScope =
  | { readonly projectId: string; readonly workspaceId?: string; readonly sessionId?: string }
  | { readonly projectId?: string; readonly workspaceId: string; readonly sessionId?: string }
  | { readonly projectId?: string; readonly workspaceId?: string; readonly sessionId: string };

/** Plugin-authored notice data. The host supplies the immutable source identity. */
export interface ServerPluginNoticeInput {
  /** Optional PI WEB-generated presentation; unknown metadata retains the raw message. Diagnostic detail is limited to 4096 code units. */
  readonly presentation?: ServerNoticePresentation;
  readonly severity: ServerPluginNoticeSeverity;
  /** Non-empty human-readable text, limited to 4 KiB of UTF-8. */
  readonly message: string;
  /** Omit for a global notice; a supplied scope must contain at least one id. */
  readonly scope?: ServerPluginNoticeScope;
  /** Detached metadata; keys never affect visibility. Limited to 16 KiB and JSON depth 32. */
  readonly context?: JsonObject;
}

/**
 * Optional versioned capability for recording host-owned server notices.
 * It remains live through activation, start, active operation, and shutdown
 * dependency cleanup, then is revoked before failed-start rollback or this
 * plugin's ordinary disposal begins.
 */
export interface ServerPluginNoticeReporterV1 {
  readonly version: 1;
  /** Throws after reporter revocation or when the complete input is invalid. */
  readonly record: (input: ServerPluginNoticeInput) => void;
}

/** Host-owned logger supplied through the frozen activation context. */
export interface ServerPluginLogger {
  readonly debug: (message: string, details?: JsonObject) => void;
  readonly info: (message: string, details?: JsonObject) => void;
  readonly warn: (message: string, details?: JsonObject) => void;
  readonly error: (message: string, details?: JsonObject) => void;
}

export interface ServerPluginExecFileRequest {
  file: string;
  args?: readonly string[];
  cwd?: string;
  env?: Readonly<Record<string, string>>;
  /** Environment keys removed after host defaults and plugin overrides merge. */
  unsetEnv?: readonly string[];
  /** Requested timeout; the host may apply a lower maximum. */
  timeoutMs?: number;
  signal: AbortSignal;
}

export interface ServerPluginExecFileResult {
  exitCode: number | null;
  signal: string | null;
  stdout: string;
  stderr: string;
  stdoutTruncated: boolean;
  stderrTruncated: boolean;
}

/** Current host authority selected only by opaque project and workspace ids. */
export interface PiWebHostWorkspaceSelection {
  readonly projectId: string;
  readonly workspaceId: string;
}

/** Detached project and workspace projections resolved from current host authority. */
export interface PiWebHostWorkspaceAuthority {
  readonly project: ProjectInput;
  readonly workspace: ServerPluginPeerWorkspace;
}

/** Package-attributed resolver for current project/workspace authority. */
export interface PiWebHostWorkspacesV1 {
  readonly version: 1;
  /** Re-resolve both ids on every call; stale or mismatched selections reject. */
  readonly resolve: (selection: PiWebHostWorkspaceSelection) => Promise<PiWebHostWorkspaceAuthority>;
}

/** Exact workspaces v1 capability supplied separately for each declaring server plugin. */
export const PI_WEB_HOST_WORKSPACES_CAPABILITY: PluginCapability<PiWebHostWorkspacesV1, 1> = Object.freeze({
  pluginId: "pi-web.host",
  id: "workspaces",
  version: 1,
  parse: snapshotPiWebHostWorkspacesV1,
});

/** Bounded input for one host-owned Pi session run in current workspace authority. */
export interface PiWebHostPiSessionRunInput {
  /** Opaque current project id, limited to 512 characters. */
  readonly projectId: string;
  /** Opaque current workspace id, limited to 512 characters. */
  readonly workspaceId: string;
  /** Non-empty initial prompt, limited to 64 KiB of UTF-8. */
  readonly prompt: string;
  /** Exact provider/model-id; omission uses normal session defaults. */
  readonly model?: string;
  /** Omission uses normal session defaults. Unsupported levels reject before prompting. */
  readonly thinkingLevel?: ThinkingLevel;
}

/** Detached final outcome for one host-owned Pi session run. */
export type PiWebHostPiSessionRunCompletion =
  | { readonly status: "completed" }
  | {
      readonly status: "failed";
      /** Non-empty host-projected failure text, limited to 4 KiB of UTF-8. */
      readonly error: string;
    }
  | { readonly status: "cancelled" };

/** Published host-owned conversation; creation does not open a messaging connection. */
export interface PiWebHostPiSessionCreated {
  readonly sessionId: string;
}

/** Host-owned conversation identity; initial completion never closes the session. */
export interface PiWebHostPiSessionRun extends PiWebHostPiSessionCreated {
  /** Initial submission outcome, including final provider errors; not later user turns. */
  readonly completion: Promise<PiWebHostPiSessionRunCompletion>;
  /** Effective startup settings, when reported by the host. */
  readonly model?: string;
  readonly thinkingLevel?: ThinkingLevel;
}

/** Bounded initial-run admission. Plugin revocation cancels only unpublished startup. */
export interface PiWebHostPiSessionsV1 {
  readonly version: 1;
  /** Publish an observed session without a prompt; connect separately before companion kickoff. */
  readonly create: (input: PiWebHostWorkspaceSelection) => Promise<PiWebHostPiSessionCreated>;
  /** Re-resolve current authority, start one session, and admit its initial prompt.
   * No implicit model/thinking fallback. Errors with code PI_SESSION_MODEL_UNAVAILABLE
   * or PI_SESSION_THINKING_UNAVAILABLE guarantee no initial prompt was submitted.
   */
  readonly run: (input: PiWebHostPiSessionRunInput) => Promise<PiWebHostPiSessionRun>;
}

/** Exact PI sessions v1 capability supplied separately for each declaring server plugin. */
export const PI_WEB_HOST_PI_SESSIONS_CAPABILITY: PluginCapability<PiWebHostPiSessionsV1, 1> = Object.freeze({
  pluginId: "pi-web.host",
  id: "pi-sessions",
  version: 1,
  parse: snapshotPiWebHostPiSessionsV1,
});

/** Exact hosted conversation on the selected machine; creation is separate. */
export interface PiWebHostPiSessionSelection extends PiWebHostWorkspaceSelection {
  readonly sessionId: string;
}

/** Ephemeral connection to one hosted session's native pi.events bus. */
export interface PiWebHostPiSessionConnection {
  /** Aborts on close, plugin disposal, or hosted runtime replacement/close. */
  readonly signal: AbortSignal;
  /** Subscribe before emitting: replies may arrive synchronously. No replay. */
  readonly on: (channel: string, handler: (data: unknown) => void | Promise<void>) => () => void;
  /** Native fire-and-forget delivery; not an acknowledgement or agent completion. */
  readonly emit: (channel: string, data: unknown) => void;
  /** Idempotent; detaches listeners without stopping the conversation. */
  readonly close: () => void;
}

export interface PiWebHostPiSessionEventsV1 {
  readonly version: 1;
  readonly connect: (selection: PiWebHostPiSessionSelection) => Promise<PiWebHostPiSessionConnection>;
}

/** Session-local package messaging, not an agent-control or SDK capability. */
export const PI_WEB_HOST_PI_SESSION_EVENTS_CAPABILITY: PluginCapability<PiWebHostPiSessionEventsV1, 1> = Object.freeze({
  pluginId: "pi-web.host",
  id: "pi-session-events",
  version: 1,
  parse: snapshotPiWebHostPiSessionEventsV1,
});

/** Resolver containing only the exact capability requirements declared by a plugin. */
export interface ServerPluginCapabilityResolver {
  readonly resolve: <Value>(capability: PluginCapability<Value>) => Value;
}

/** Frozen values supplied once all declared dependencies are active. */
export interface ServerPluginStartContext {
  readonly capabilities: ServerPluginCapabilityResolver;
  /** Signal for this bounded start invocation, not the plugin lifetime. */
  readonly signal: AbortSignal;
}

/**
 * Signals passed to lifecycle callbacks are scoped to that single invocation
 * and are aborted when it times out or settles. Lifetime cancellation is
 * supplied separately during activation and precedes bounded disposal.
 */
export interface ServerPluginActivationV5 {
  workspaceProvider?: WorkspaceProvider;
  /** Serve bounded requests and optional duplex channels from this package's paired browser entry. */
  peer?: ServerPluginPeerV5;
  /** Typed capability values owned by this plugin and published only after start succeeds. */
  provides?: readonly PluginCapabilityProvision[];
  /** Initialize resources after every exact declared capability requirement is active. */
  start?(context: ServerPluginStartContext): MaybePromise<void>;
  /** Release resources within one host-bounded disposal invocation. */
  dispose?(signal: AbortSignal): MaybePromise<void>;
  /** Inspect health within one host-bounded health invocation. */
  health?(signal: AbortSignal): MaybePromise<ServerPluginHealth>;
}

export interface ServerPluginHealth {
  status: "healthy" | "degraded" | "unhealthy";
  message?: string;
  details?: JsonObject;
}

/**
 * Capabilities for this package's matching browser entry. An activation may
 * supply a request handler, a channel handler, or both, but never neither.
 */
export type LegacyServerPluginPeer =
  | {
      request(context: LegacyServerPluginPeerRequestContext): MaybePromise<JsonValue>;
      openChannel?(context: LegacyServerPluginPeerChannelOpenContext): MaybePromise<ServerPluginPeerChannel>;
    }
  | {
      request?: undefined;
      openChannel(context: LegacyServerPluginPeerChannelOpenContext): MaybePromise<ServerPluginPeerChannel>;
    };

export type ServerPluginPeerV5 =
  | {
      request(context: ServerPluginPeerRequestContextV5): MaybePromise<JsonValue>;
      resource?(context: ServerPluginPeerResourceContextV5): MaybePromise<ServerPluginResourceResponse>;
      /** Open one finite-lived, host-bounded duplex channel. */
      openChannel?(context: ServerPluginPeerChannelOpenContextV5): MaybePromise<ServerPluginPeerChannel>;
    }
  | {
      request?: undefined;
      /** Open one finite-lived, host-bounded duplex channel. */
      openChannel(context: ServerPluginPeerChannelOpenContextV5): MaybePromise<ServerPluginPeerChannel>;
      resource?(context: ServerPluginPeerResourceContextV5): MaybePromise<ServerPluginResourceResponse>;
    }
  | {
      request?: undefined;
      openChannel?: undefined;
      resource(context: ServerPluginPeerResourceContextV5): MaybePromise<ServerPluginResourceResponse>;
    };

/** Channel instance returned by `openChannel()` after the host validates scope. */
export interface ServerPluginPeerChannel {
  /** Consume one browser-authored JSON frame in accepted order within a host-bounded invocation. */
  receive(data: JsonValue, signal: AbortSignal): MaybePromise<void>;
  /**
   * Optional plugin-owned completion signal. Resolve it only after the final
   * send; the host boundedly drains accepted transport work before physical
   * close and admission release.
   */
  readonly closed?: PromiseLike<void>;
  /** Release channel resources once after disconnect, failure, expiry, shutdown, or plugin completion. */
  close?(context: ServerPluginPeerChannelCloseContext): MaybePromise<void>;
}

export interface ServerPluginPeerChannelCloseContext {
  readonly code: number;
  readonly reason: string;
  /** Signal for this bounded close invocation, not the already-ended channel lifetime. */
  readonly signal: AbortSignal;
}

/** Host-resolved, browser-visible workspace projection without provider-private data. */
export interface ServerPluginPeerWorkspace {
  readonly id: string;
  readonly projectId: string;
  readonly path: string;
  readonly label: string;
  readonly isMain: boolean;
  readonly provider?: WorkspaceProviderMetadata;
}

/**
 * Every value is host-derived, cloned, and frozen. The signal belongs only to
 * this callback and is aborted when the request times out, is cancelled, or
 * settles.
 */
export type ServerPluginPeerScope =
  | { readonly kind: "machine" }
  | { readonly kind: "project"; readonly project: ProjectInput }
  | { readonly kind: "workspace"; readonly project: ProjectInput; readonly workspace: ServerPluginPeerWorkspace };

export type LegacyServerPluginPeerRequestContext = Omit<ServerPluginPeerRequestContextV5, "scope"> & {
  readonly project: ProjectInput;
  readonly workspace: ServerPluginPeerWorkspace;
};

/** Binary resource metadata is allowlisted; plugins cannot supply arbitrary HTTP headers. */
export interface ServerPluginResourceResponse {
  readonly body: Uint8Array | AsyncIterable<Uint8Array>;
  readonly contentType: string;
  readonly contentLength?: number;
  readonly statusCode?: 200 | 206 | 416;
  readonly contentRange?: string;
  readonly acceptRanges?: "bytes";
}

/** The signal stays live until the body ends, is cancelled, or reaches its lifetime limit. */
export interface ServerPluginPeerResourceContextV5 extends ServerPluginPeerRequestContextV5 {
  readonly range?: string;
}

export interface ServerPluginPeerRequestContextV5 {
  readonly scope: ServerPluginPeerScope;
  readonly operation: string;
  readonly input: JsonValue;
  readonly signal: AbortSignal;
}

/**
 * Host-resolved channel scope. `signal` remains live for the channel lifetime
 * and is aborted on disconnect, failure, expiry, or shutdown. `send()` clones
 * and bounds one JSON frame synchronously; success means queue acceptance, not
 * remote receipt. Invalid data or host queue overflow throws and closes the channel.
 */
export type LegacyServerPluginPeerChannelOpenContext = LegacyServerPluginPeerRequestContext & {
  readonly send: (data: JsonValue) => void;
};

export interface ServerPluginPeerChannelOpenContextV5 {
  readonly scope: ServerPluginPeerScope;
  readonly operation: string;
  readonly input: JsonValue;
  readonly signal: AbortSignal;
  readonly send: (data: JsonValue) => void;
}

/** Host-attributed invocation for provider-owned external integrations. */
export interface ServerPluginWorkspaceNotifications {
  /** An argv invocation attributed to this plugin and registered project; providers own any hook-specific argument filtering. */
  readonly command: (projectId: string) => readonly string[];
}

/** Optional external integration maintained only for the project's current provider. */
export interface WorkspaceProviderIntegration {
  /** Idempotently maintain integration, including removal when plugin settings disable it. Failure never changes discovery authority. */
  reconcile(project: ProjectInput, signal: AbortSignal): Promise<void>;
  /** Apply provider-owned policy to an incoming hint. A true result asks the host to invalidate workspace projections, not register a path. */
  acceptNotification(project: ProjectInput, signal: AbortSignal): Promise<boolean>;
}

/**
 * Every signal supplied to a provider is scoped to that single callback
 * invocation. The host aborts it when the operation times out or settles; it
 * must not be retained as a plugin-lifetime shutdown signal.
 */
export interface WorkspaceProvider {
  /** External integration lifecycle; separate from side-effect-free probing and listing. */
  integration?: WorkspaceProviderIntegration;
  /** Fallback providers are considered only after all primary providers pass. */
  fallback?: boolean;
  probe(project: ProjectInput, signal: AbortSignal): Promise<ProviderClaim>;
  list(project: ProjectInput, signal: AbortSignal): Promise<ProviderWorkspace[]>;
  prepareRemove?(context: ProviderRemoveContext): Promise<WorkspaceRemovePlan>;
}

export type ProviderClaim = "claim" | "pass";

export interface ProjectInput {
  readonly id: string;
  readonly name: string;
  readonly path: string;
}

export interface ProviderWorkspace {
  /** Provider-local stable key; the host derives the public workspace id. */
  key: string;
  /** Absolute workspace path. The host validates ownership and path invariants. */
  path: string;
  label: string;
  isMain: boolean;
  /** Opaque provider-private data returned to this provider during the resolution. */
  data?: JsonValue;
  /**
   * Serializable data included in browser workspace responses. It is visible
   * to all browser code and API consumers, so it must never contain secrets.
   */
  publicMetadata?: JsonObject;
  removal?: WorkspaceRemovalPresentation;
}

export interface ProviderRemoveContext {
  readonly project: ProjectInput;
  /** Host-validated, frozen projection of one listed provider workspace. */
  readonly workspace: Readonly<ProviderWorkspace>;
  readonly signal: AbortSignal;
}

/**
 * Plugin-authored plan for a visible host terminal run. Returning this plan
 * approves the operation; it does not mean removal has completed.
 */
export interface WorkspaceRemovePlan {
  /** Optional generated title provenance; unknown metadata retains the authored title. */
  titlePresentation?: import("./shared/terminalTitlePresentation.js").TerminalTitlePresentation;
  /** Human-readable title for the host-owned terminal run. */
  title: string;
  /**
   * Shell source interpreted by the host's login shell. The host chooses a safe
   * current non-target workspace as the working directory, so any workspace
   * path used here must be the absolute `workspace.path` supplied in the
   * request and must be shell-quoted by the provider. Keep the removal in the
   * foreground: the host records completion when the shell exits, with exit 0
   * meaning the removal succeeded.
   */
  command: string;
}

function snapshotPiWebHostWorkspacesV1(value: unknown): PiWebHostWorkspacesV1 {
  if (typeof value !== "object" || value === null) throw invalidPiWebHostWorkspaces();
  const version: unknown = Reflect.get(value, "version");
  const resolve: unknown = Reflect.get(value, "resolve");
  if (version !== 1 || typeof resolve !== "function") throw invalidPiWebHostWorkspaces();
  return Object.freeze({
    version: 1,
    resolve: async (selection: PiWebHostWorkspaceSelection) => {
      const requested = snapshotPiWebHostWorkspaceSelection(selection);
      const authority: unknown = await Reflect.apply(resolve, value, [requested]);
      return snapshotPiWebHostWorkspaceAuthority(authority, requested);
    },
  });
}

function snapshotPiWebHostPiSessionEventsV1(value: unknown): PiWebHostPiSessionEventsV1 {
  if (typeof value !== "object" || value === null) throw new Error("Invalid PI session events capability");
  const connect: unknown = Reflect.get(value, "connect");
  if (Reflect.get(value, "version") !== 1 || typeof connect !== "function") throw new Error("Invalid PI session events capability");
  return Object.freeze({
    version: 1,
    connect: async (selection: PiWebHostPiSessionSelection): Promise<PiWebHostPiSessionConnection> => {
      const workspace = snapshotPiWebHostWorkspaceSelection({ projectId: selection.projectId, workspaceId: selection.workspaceId });
      const sessionId = selection.sessionId;
      if (typeof sessionId !== "string" || sessionId.trim() === "" || sessionId.length > 512) throw new Error("Invalid hosted session id");
      const connection: unknown = await Reflect.apply(connect, value, [{ ...workspace, sessionId }]);
      if (typeof connection !== "object" || connection === null) throw new Error("Invalid PI session events connection");
      const signal: unknown = Reflect.get(connection, "signal");
      const on: unknown = Reflect.get(connection, "on");
      const emit: unknown = Reflect.get(connection, "emit");
      const close: unknown = Reflect.get(connection, "close");
      if (!(signal instanceof AbortSignal) || typeof on !== "function" || typeof emit !== "function" || typeof close !== "function") {
        throw new Error("Invalid PI session events connection");
      }
      return Object.freeze({
        signal,
        on: (channel: string, handler: (data: unknown) => void | Promise<void>): (() => void) => {
          const unsubscribe: unknown = Reflect.apply(on, connection, [channel, handler]);
          if (typeof unsubscribe !== "function") throw new Error("Invalid PI event unsubscribe function");
          return () => { Reflect.apply(unsubscribe, undefined, []); };
        },
        emit: (channel: string, data: unknown): void => { Reflect.apply(emit, connection, [channel, data]); },
        close: (): void => { Reflect.apply(close, connection, []); },
      });
    },
  });
}

function snapshotPiWebHostPiSessionsV1(value: unknown): PiWebHostPiSessionsV1 {
  if (typeof value !== "object" || value === null) throw invalidPiWebHostPiSessions();
  const version: unknown = Reflect.get(value, "version");
  const run: unknown = Reflect.get(value, "run");
  const create: unknown = Reflect.get(value, "create");
  if (version !== 1 || typeof run !== "function" || typeof create !== "function") throw invalidPiWebHostPiSessions();
  return Object.freeze({
    version: 1,
    create: async (input: PiWebHostWorkspaceSelection) => {
      const requested = snapshotPiWebHostWorkspaceSelection(input);
      const result: unknown = await Reflect.apply(create, value, [requested]);
      if (!isPublicJsonObject(result)) throw new Error("PI WEB host PI sessions capability v1 must return a created session object");
      const sessionId = requiredBoundedPiSessionString(Reflect.get(result, "sessionId"), "returned sessionId", 512);
      return Object.freeze({ sessionId });
    },
    run: async (input: PiWebHostPiSessionRunInput) => {
      const requested = snapshotPiWebHostPiSessionRunInput(input);
      const result: unknown = await Reflect.apply(run, value, [requested]);
      return snapshotPiWebHostPiSessionRun(result);
    },
  });
}

function snapshotPiWebHostPiSessionRunInput(value: unknown): PiWebHostPiSessionRunInput {
  if (!isPublicJsonObject(value)) throw new Error("PI WEB host PI sessions capability v1 run input must be an object");
  const supportedKeys = new Set(["projectId", "workspaceId", "prompt", "model", "thinkingLevel"]);
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string" || !supportedKeys.has(key)) {
      throw new Error(`Unsupported PI WEB host PI sessions capability v1 run input field: ${String(key)}`);
    }
  }
  if (!Object.hasOwn(value, "projectId") || !Object.hasOwn(value, "workspaceId") || !Object.hasOwn(value, "prompt")) {
    throw new Error("PI WEB host PI sessions capability v1 run input must contain projectId, workspaceId, and prompt");
  }
  const projectId = requiredBoundedPiSessionString(Reflect.get(value, "projectId"), "projectId", 512);
  const workspaceId = requiredBoundedPiSessionString(Reflect.get(value, "workspaceId"), "workspaceId", 512);
  const prompt = requiredBoundedPiSessionUtf8String(Reflect.get(value, "prompt"), "prompt", 64 * 1024);
  const settings = snapshotPiSessionSettings(value);
  return Object.freeze({ projectId, workspaceId, prompt, ...settings });
}

function snapshotPiWebHostPiSessionRun(value: unknown): PiWebHostPiSessionRun {
  if (!isPublicJsonObject(value)) throw new Error("PI WEB host PI sessions capability v1 must return a run object");
  const sessionId = requiredBoundedPiSessionString(Reflect.get(value, "sessionId"), "returned sessionId", 512);
  const completionValue: unknown = Reflect.get(value, "completion");
  if (!isPromiseLike(completionValue)) {
    throw new Error("PI WEB host PI sessions capability v1 run must expose completion");
  }
  const completion = Promise.resolve(completionValue).then(snapshotPiWebHostPiSessionRunCompletion);
  return Object.freeze({ sessionId, completion, ...snapshotPiSessionSettings(value) });
}

function snapshotPiSessionSettings(value: Record<string, unknown>): { readonly model?: string; readonly thinkingLevel?: ThinkingLevel } {
  const modelValue = Reflect.get(value, "model");
  const thinkingValue = Reflect.get(value, "thinkingLevel");
  const model = modelValue === undefined ? undefined : requiredBoundedPiSessionString(modelValue, "model", 512);
  if (thinkingValue !== undefined && (typeof thinkingValue !== "string" || !isKnownThinkingLevel(thinkingValue))) {
    throw new Error("Invalid PI WEB host PI sessions thinkingLevel");
  }
  return {
    ...(model === undefined ? {} : { model }),
    ...(thinkingValue === undefined ? {} : { thinkingLevel: thinkingValue }),
  };
}

function snapshotPiWebHostPiSessionRunCompletion(value: unknown): PiWebHostPiSessionRunCompletion {
  if (!isPublicJsonObject(value)) throw new Error("PI WEB host PI sessions capability v1 completion must be an object");
  const status: unknown = Reflect.get(value, "status");
  if (status === "completed" || status === "cancelled") return Object.freeze({ status });
  if (status !== "failed") throw new Error("PI WEB host PI sessions capability v1 completion status is invalid");
  const error = requiredBoundedPiSessionUtf8String(Reflect.get(value, "error"), "completion error", 4 * 1024);
  return Object.freeze({ status, error });
}

function snapshotPiWebHostWorkspaceSelection(value: unknown): PiWebHostWorkspaceSelection {
  if (!isPublicJsonObject(value)) throw new Error("PI WEB host workspaces capability v1 selection must be an object");
  const supportedKeys = new Set(["projectId", "workspaceId"]);
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string" || !supportedKeys.has(key)) {
      throw new Error(`Unsupported PI WEB host workspaces capability v1 selection field: ${String(key)}`);
    }
  }
  if (!Object.hasOwn(value, "projectId") || !Object.hasOwn(value, "workspaceId")) {
    throw new Error("PI WEB host workspaces capability v1 selection must contain projectId and workspaceId");
  }
  const projectId = requiredPublicString(Reflect.get(value, "projectId"), "selection projectId");
  const workspaceId = requiredPublicString(Reflect.get(value, "workspaceId"), "selection workspaceId");
  return Object.freeze({ projectId, workspaceId });
}

function snapshotPiWebHostWorkspaceAuthority(
  value: unknown,
  requested: PiWebHostWorkspaceSelection,
): PiWebHostWorkspaceAuthority {
  if (!isPublicJsonObject(value)) throw new Error("PI WEB host workspaces capability v1 must return an authority object");
  const project = snapshotPiWebHostProject(Reflect.get(value, "project"));
  const workspace = snapshotPiWebHostWorkspace(Reflect.get(value, "workspace"));
  if (workspace.projectId !== project.id) {
    throw new Error("PI WEB host workspaces capability v1 returned mismatched project and workspace scopes");
  }
  if (project.id !== requested.projectId || workspace.id !== requested.workspaceId) {
    throw new Error("PI WEB host workspaces capability v1 returned authority outside the requested selection");
  }
  return Object.freeze({ project, workspace });
}

function snapshotPiWebHostProject(value: unknown): ProjectInput {
  if (!isPublicJsonObject(value)) throw new Error("PI WEB host workspaces capability v1 project must be an object");
  const id = requiredPublicString(Reflect.get(value, "id"), "project id");
  const name = requiredPublicString(Reflect.get(value, "name"), "project name");
  const path = requiredPublicString(Reflect.get(value, "path"), "project path");
  return Object.freeze({ id, name, path });
}

function snapshotPiWebHostWorkspace(value: unknown): ServerPluginPeerWorkspace {
  if (!isPublicJsonObject(value)) throw new Error("PI WEB host workspaces capability v1 workspace must be an object");
  const id = requiredPublicString(Reflect.get(value, "id"), "workspace id");
  const projectId = requiredPublicString(Reflect.get(value, "projectId"), "workspace projectId");
  const path = requiredPublicString(Reflect.get(value, "path"), "workspace path");
  const label = requiredPublicString(Reflect.get(value, "label"), "workspace label");
  const isMain: unknown = Reflect.get(value, "isMain");
  if (typeof isMain !== "boolean") {
    throw new Error("PI WEB host workspaces capability v1 workspace isMain must be a boolean");
  }
  const providerValue: unknown = Reflect.get(value, "provider");
  const provider = providerValue === undefined ? undefined : snapshotPiWebHostWorkspaceProvider(providerValue);
  return Object.freeze({ id, projectId, path, label, isMain, ...(provider === undefined ? {} : { provider }) });
}

function snapshotPiWebHostWorkspaceProvider(value: unknown): WorkspaceProviderMetadata {
  if (!isPublicJsonObject(value)) throw new Error("PI WEB host workspaces capability v1 workspace provider must be an object");
  const pluginId = requiredPublicString(Reflect.get(value, "pluginId"), "workspace provider pluginId");
  const capabilitiesValue: unknown = Reflect.get(value, "capabilities");
  if (!isPublicJsonObject(capabilitiesValue)) {
    throw new Error("PI WEB host workspaces capability v1 workspace provider capabilities are invalid");
  }
  const remove: unknown = Reflect.get(capabilitiesValue, "remove");
  if (typeof remove !== "boolean") {
    throw new Error("PI WEB host workspaces capability v1 workspace provider capabilities are invalid");
  }
  const capabilities = Object.freeze({ remove });
  const metadataValue: unknown = Reflect.get(value, "metadata");
  const metadata = metadataValue === undefined
    ? undefined
    : clonePublicJsonObject(metadataValue, "workspace provider metadata");
  return Object.freeze({ pluginId, capabilities, ...(metadata === undefined ? {} : { metadata }) });
}

function clonePublicJsonObject(value: unknown, label: string): JsonObject {
  if (!isPublicJsonObject(value)) throw new Error(`PI WEB host workspaces capability v1 ${label} must be a JSON object`);
  return clonePublicJsonRecord(value, new Set<object>(), label);
}

function clonePublicJsonRecord(
  value: Record<string, unknown>,
  ancestors: Set<object>,
  label: string,
): JsonObject {
  if (ancestors.has(value)) throw new Error(`PI WEB host workspaces capability v1 ${label} must not contain cycles`);
  ancestors.add(value);
  try {
    const output: Record<string, JsonValue> = {};
    for (const key of Object.keys(value)) {
      Object.defineProperty(output, key, {
        value: clonePublicJsonValue(value[key], ancestors, label),
        enumerable: true,
        configurable: true,
        writable: true,
      });
    }
    return Object.freeze(output);
  } finally {
    ancestors.delete(value);
  }
}

function clonePublicJsonValue(value: unknown, ancestors: Set<object>, label: string): JsonValue {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error(`PI WEB host workspaces capability v1 ${label} must contain only finite JSON numbers`);
    return value;
  }
  if (Array.isArray(value)) {
    if (ancestors.has(value)) throw new Error(`PI WEB host workspaces capability v1 ${label} must not contain cycles`);
    ancestors.add(value);
    try {
      const output: JsonValue[] = [];
      for (let index = 0; index < value.length; index += 1) {
        if (!Object.hasOwn(value, index)) {
          throw new Error(`PI WEB host workspaces capability v1 ${label} must not contain sparse arrays`);
        }
        output.push(clonePublicJsonValue(value[index], ancestors, label));
      }
      return Object.freeze(output);
    } finally {
      ancestors.delete(value);
    }
  }
  if (isPublicJsonObject(value)) return clonePublicJsonRecord(value, ancestors, label);
  throw new Error(`PI WEB host workspaces capability v1 ${label} must contain only JSON values`);
}

function requiredPublicString(value: unknown, label: string): string {
  if (typeof value !== "string" || value === "") {
    throw new Error(`PI WEB host workspaces capability v1 ${label} must be a non-empty string`);
  }
  return value;
}

function requiredBoundedPiSessionString(value: unknown, label: string, maxLength: number): string {
  if (typeof value !== "string" || value === "") {
    throw new Error(`PI WEB host PI sessions capability v1 ${label} must be a non-empty string`);
  }
  if (value.length > maxLength) {
    throw new Error(`PI WEB host PI sessions capability v1 ${label} must be at most ${String(maxLength)} characters`);
  }
  return value;
}

function requiredBoundedPiSessionUtf8String(value: unknown, label: string, maxBytes: number): string {
  if (typeof value !== "string" || value === "") {
    throw new Error(`PI WEB host PI sessions capability v1 ${label} must be a non-empty string`);
  }
  if (publicStringExceedsUtf8ByteLimit(value, maxBytes)) {
    throw new Error(`PI WEB host PI sessions capability v1 ${label} must be at most ${String(maxBytes)} UTF-8 bytes`);
  }
  return value;
}

function publicStringExceedsUtf8ByteLimit(value: string, maxBytes: number): boolean {
  let bytes = 0;
  for (let index = 0; index < value.length; index += 1) {
    const codePoint = value.codePointAt(index);
    if (codePoint === undefined) break;
    if (codePoint > 0xffff) index += 1;
    bytes += codePoint <= 0x7f ? 1 : codePoint <= 0x7ff ? 2 : codePoint <= 0xffff ? 3 : 4;
    if (bytes > maxBytes) return true;
  }
  return false;
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return (typeof value === "object" && value !== null) || typeof value === "function"
    ? typeof Reflect.get(value, "then") === "function"
    : false;
}

function isPublicJsonObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function invalidPiWebHostWorkspaces(): Error {
  return new Error("PI WEB host workspaces capability v1 must expose resolve");
}

function invalidPiWebHostPiSessions(): Error {
  return new Error("PI WEB host PI sessions capability v1 must expose create and run");
}

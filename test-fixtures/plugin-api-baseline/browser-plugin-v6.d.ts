import type { LitElement, TemplateResult } from "lit";
import type { ContributionQueryValue, DisplayedMessageActionMessage, FileContentResponse, FileIconThemeContribution, HtmlTemplateTag, LocalContributionId, MachineLifecycle, MaintenanceTerminal, MarkdownExtensionToken, MessageActionMessageV5, MessageActionResult, PiWebStatusResponse, PluginBackend, PluginCapability, PluginCapabilityProvision, PluginCatalog, PluginCatalogProject, PluginCatalogWorkspace, PluginId, PluginLocalization, PluginMachine, PluginNavigate, PluginProject, PluginProjectDirectorySuggestion, PluginPromptChip, PluginSelectedSession, PluginSessionLifecycleOptions, PluginSessionLifecycleState, PluginSessionSelection, PluginSessionSnapshot, PluginStartContext, QualifiedContributionId, SessionLabelItem, StylesheetContribution, SvgTemplateTag, SyntaxHighlightToken, ThemeContributionV5, ThemePairContribution, PluginWorkspaceSelection, TranscriptMessageEntry, TranscriptToolEntry, Workspace, WorkspaceFilesCapabilityV1, WorkspaceFilesContextValue, WorkspaceInvalidation, WorkspaceLabelItem, WorkspacePanelTerminal, WorkspaceResource } from "./plugin-api.js";
/**
 * Browser v6. These declarations stand alone: do not derive them from v4 or v5, whose shapes are frozen separately.
 *
 * Within v6, minor versions only add. Mark each addition with `@since 6.x`. Removing, renaming, tightening, or
 * changing the meaning of anything below, including making a guaranteed value optional, requires v7.
 */
export interface PiWebPluginV6 {
    apiVersion: 6;
    /**
     * Oldest 6.x minor this plugin works with; defaults to 0. A host with an older minor rejects the plugin before
     * activation. Leave it lower and check `apiMinor` when an addition is optional for the plugin.
     */
    minApiMinor?: number;
    name: string;
    /** Exact capability versions that must be active before this plugin starts. */
    requires?: readonly PluginCapability[];
    activate(context: PluginActivationContextV6): PluginActivationResultV6 | Promise<PluginActivationResultV6>;
}
export interface PluginActivationContextV6 {
    readonly apiVersion: 6;
    /** Minor version provided by this host. Says an API exists, not that a conditional handle is available now. */
    readonly apiMinor: number;
    /** Stable package/source identity, including on federated machines. */
    readonly pluginId: PluginId;
    /** Host-unique identity for qualified contribution references in this runtime. */
    readonly runtimePluginId: PluginId;
    readonly html: HtmlTemplateTag;
    readonly svg: SvgTemplateTag;
    /** Signal for this bounded activation invocation, not the plugin lifetime. */
    readonly signal: AbortSignal;
    /** Aborted before failed-start rollback or browser-host shutdown disposal. */
    readonly lifetimeSignal: AbortSignal;
    readonly localization: PluginLocalization;
    /** The same service as `helpers.state`, available from activation and lasting as long as the plugin. */
    readonly state: PluginStateV6;
    /**
     * The callback helpers for work that starts outside a contribution callback, such as a state listener.
     * Lives as long as the plugin. Rejects with `unavailable` until the plugin has started.
     */
    readonly helpersFor: PluginHelpersFor;
}
export interface PluginActivationResultV6 {
    contributions: PluginContributionsV6;
    /** Typed capability values owned by this plugin and published only after start succeeds. */
    provides?: readonly PluginCapabilityProvision[];
    /** Initialize resources after every exact declared capability requirement is active. */
    start?(context: PluginStartContext): void | Promise<void>;
    /** Release resources within one host-bounded disposal invocation. */
    dispose?(signal: AbortSignal): void | Promise<void>;
}
export interface PluginContributionsV6 {
    actions?: PluginActionV6[];
    applicationPanels?: ApplicationPanelContributionV6[];
    sidebarPanels?: SidebarPanelContributionV6[];
    workspacePanels?: WorkspacePanelContributionV6[];
    workspaceLabels?: WorkspaceLabelContributionV6[];
    sessionLabels?: SessionLabelContributionV6[];
    messageActions?: MessageActionContributionV6[];
    composerModelControls?: ComposerModelControlContributionV6[];
    contentRenderers?: ContentRendererContributionV6[];
    filePreviewers?: FilePreviewerContributionV6[];
    syntaxHighlighters?: SyntaxHighlighterContributionV6[];
    markdownExtensions?: MarkdownExtensionContributionV6[];
    transcriptRenderers?: TranscriptRendererContributionV6[];
    stylesheets?: StylesheetContribution[];
    fileIconThemes?: FileIconThemeContribution[];
    /** @deprecated Declare static themes in package.json piWeb.plugins[].themes with browserRoot and stylesheet paths. */
    themes?: ThemeContributionV5[];
    /** @deprecated Declare static pairs in package.json piWeb.plugins[].themePairs instead. */
    themePairs?: ThemePairContribution[];
}
/**
 * Captured IDs, never a live selection. Valid forms: {}, machine, machine/project,
 * machine/project/workspace, or any machine target with a session (including a transcript
 * whose workspace is unknown). A workspace always requires its project.
 */
export interface PluginCallbackTarget {
    readonly machineId?: string;
    readonly projectId?: string;
    readonly workspaceId?: string;
    readonly sessionId?: string;
}
/** Valid shapes for constructing explicit targets with `satisfies`. */
export type PluginTargetV6 = {
    readonly [Key in keyof PluginCallbackTarget]?: never;
} | (PluginMachineTarget & {
    readonly workspaceId?: never;
}) | PluginWorkspaceTarget;
export interface PluginMachineTarget extends PluginCallbackTarget {
    readonly machineId: string;
}
export interface PluginWorkspaceTarget extends PluginMachineTarget {
    readonly projectId: string;
    readonly workspaceId: string;
}
export interface PluginConversationTarget extends PluginWorkspaceTarget {
    readonly sessionId: string;
}
/** A transcript always names its conversation; its workspace can be unknown. */
export interface PluginTranscriptTarget extends PluginMachineTarget {
    readonly sessionId: string;
}
/**
 * - `not-selected`: the operation needs the browser to still show the target. Reselect it or drop the work.
 * - `unavailable`: the target has no such scope, or the plugin, provider, workspace or editor isn't available now.
 *
 * Later minors can add codes; treat an unknown one as `unavailable`.
 */
export type PluginHelperErrorCode = "not-selected" | "unavailable";
/**
 * Host-side refusals from helpers. Match `code`, not `message`. Cancellation and revoked handles use the platform's
 * `AbortError` instead, malformed arguments a `TypeError`, and failed requests keep their own error.
 */
export interface PluginHelperError extends Error {
    readonly name: "PluginHelperError";
    readonly code: PluginHelperErrorCode;
}
export interface PluginPromptEditorV6 {
    /** Replace the current selection or insert at the cursor in the captured editor. */
    readonly insertText: (text: string) => void;
    /** Read the captured editor. An empty string means the draft is empty. */
    readonly getText: () => string;
    /** Null means the captured editor is ready but has no selection. */
    readonly getSelection: () => {
        start: number;
        end: number;
        text: string;
    } | null;
    /** Stage or replace one plugin-owned chip; does not submit the draft or require a mounted editor. */
    readonly setChip: (chip: PluginPromptChip) => void;
    /** Withdraw a chip without notification. An unknown chip ID is harmless. */
    readonly removeChip: (id: string) => void;
}
/** Revocation prevents new work, not a write already accepted by the host. */
export type PluginWorkspaceFilesV6 = Required<WorkspaceFilesCapabilityV1>;
/**
 * Detached browser state: what the browser shows, not a callback's target. Callbacks get the snapshot current when they
 * were called as `context.state`; use the `state` service to read it again or observe changes.
 */
export interface PluginStateSnapshotV6 {
    /** Undefined before machines load. */
    readonly selectedMachine?: Readonly<PluginMachine>;
    readonly selectedProject?: PluginProject;
    readonly selectedWorkspace?: Readonly<Workspace>;
    readonly mainView?: "navigation" | "chat" | "workspace";
    readonly workspaceTool?: QualifiedContributionId;
    readonly piWebStatus?: Readonly<PiWebStatusResponse>;
    readonly selectedSession?: Readonly<PluginSelectedSession & {
        readonly busy: boolean;
        readonly model?: {
            readonly provider: string;
            readonly id: string;
        };
    }>;
}
/** Optional shorter lifetime for a lookup and its handles, or a subscription. */
export interface PluginOperationOptionsV6 {
    readonly signal?: AbortSignal;
}
export interface PluginStateV6 {
    readonly getSnapshot: () => PluginStateSnapshotV6;
    /** Changed snapshots after browser commits, not an initial notification. Returns an idempotent unsubscribe. */
    readonly subscribe: (listener: (state: PluginStateSnapshotV6) => void | Promise<void>, options?: PluginOperationOptionsV6) => () => void;
}
/** `cancelled` means the user or a session hook declined and nothing changed. */
export type PluginHistoryResultV6 = "done" | "cancelled";
/** Project lookups beyond `catalog.projects`. */
export interface PluginProjectsV6 {
    readonly machineId: string;
    /** Suggest directories matching a path query using the host's project picker rules. */
    readonly suggestDirectories: (query: string) => Promise<readonly PluginProjectDirectorySuggestion[]>;
    /** Parent folder resolved on this machine. `configured: false` is a suggestion, not a saved convention. */
    readonly getWorktreeFolder: (projectId: string) => Promise<{
        readonly path: string;
        readonly configured: boolean;
    }>;
}
/** A session the browser knows about in the currently selected workspace. */
export interface PluginBrowserSession {
    readonly id: string;
    readonly label: string;
    readonly persistence: "persisted" | "transient" | "unknown";
    /** Progress of an unsaved session's creation, when reported by the runtime. */
    readonly creation?: "active" | "error";
    readonly messageCount: number;
    readonly archived: boolean;
    readonly created: string;
    readonly modified: string;
    readonly archivedAt?: string;
    /** Explicitly public session metadata, not transcript entries. */
    readonly metadata?: PluginSessionSnapshot["metadata"];
    /** Missing means no known parent in this workspace; `hasParent` includes parents outside the list. */
    readonly parentSessionId?: string;
    readonly hasParent: boolean;
    readonly agentSubsession: boolean;
    /** Uploading or working, even when intervention takes precedence in `attention`. */
    readonly busy: boolean;
    readonly attention: Pick<PluginSessionAttention, "activity" | "unread">;
}
export interface PluginBrowserSessionList {
    readonly workspace: PluginWorkspaceSelection;
    readonly sessions: readonly PluginBrowserSession[];
    readonly startingCount: number;
    /** The initial rows for this workspace are still being loaded. */
    readonly loading?: true;
}
export type PluginBrowserSessionCommand = {
    readonly kind: "open" | "discard";
    readonly sessionId: string;
} | {
    readonly kind: "mark-read" | "archive" | "delete-archived";
    readonly sessionIds: readonly string[];
} | {
    readonly kind: "preview-cleanup";
}
/** On closing an archived group, clear the matching archived selection when the workspace has no current sessions. */
 | {
    readonly kind: "deselect-archived";
    readonly sessionId: string;
};
export interface PluginBrowserSessions {
    /** Run a browser command on the named current workspace. Unsaved sessions are valid targets for open and discard. */
    readonly run: (workspace: PluginWorkspaceSelection, command: PluginBrowserSessionCommand, options?: PluginOperationOptionsV6) => Promise<void>;
    /** The selected workspace on this machine, or undefined if the browser is elsewhere. Includes unsaved sessions. */
    readonly getSnapshot: () => PluginBrowserSessionList | undefined;
    /** Changed snapshots only. Leaving the machine or workspace can produce undefined. */
    readonly subscribe: (listener: (list: PluginBrowserSessionList | undefined) => void | Promise<void>, options?: PluginOperationOptionsV6) => () => void;
}
/**
 * Operations on any saved session on this machine, selected or not. They leave browser navigation alone; use
 * `selection` for the commands a person would run on the open chat. Pins protect cleanup, not these explicit commands.
 */
export interface PluginSessionsV6 {
    readonly machineId: string;
    /** Observe the browser's current sessions, independently of the saved catalog. @since 6.0 */
    readonly browser: PluginBrowserSessions;
    readonly get: (target: PluginSessionSelection, options?: PluginSessionLifecycleOptions) => Promise<PluginSessionLifecycleState>;
    readonly pin: (target: PluginSessionSelection, options?: PluginSessionLifecycleOptions) => Promise<void>;
    /** Remove the target workspace's pin; pins in other scopes remain in effect. */
    readonly unpin: (target: PluginSessionSelection, options?: PluginSessionLifecycleOptions) => Promise<void>;
    readonly archive: (target: PluginSessionSelection, options?: PluginSessionLifecycleOptions) => Promise<void>;
    readonly restore: (target: PluginSessionSelection, options?: PluginSessionLifecycleOptions) => Promise<void>;
    /** Permanent deletion; the target must already be archived and have no active work. */
    readonly delete: (target: PluginSessionSelection, options?: PluginSessionLifecycleOptions) => Promise<void>;
    /** Interrupt current work and clear queued prompts without closing the runtime or preventing later wake-ups. */
    readonly abort: (target: PluginSessionSelection, options?: PluginSessionLifecycleOptions) => Promise<void>;
    /** Stop work and unload the runtime, preserving any saved conversation. */
    readonly close: (target: PluginSessionSelection, options?: PluginSessionLifecycleOptions) => Promise<void>;
    /**
     * Current activity and unread state of a catalog row, for display. Read it during render: the host rerenders panels
     * and labels as it changes.
     */
    readonly attention: (session: PluginSessionSnapshot) => PluginSessionAttention;
}
/** An active session can also have unread activity. */
export interface PluginSessionAttention {
    readonly unread: boolean;
    readonly activity: "idle" | "working" | "sending" | "needs-input";
    /** Ongoing work independent of the primary activity, when provided by the host. */
    readonly busy?: boolean;
    /** The host's own mark for this state, if any, for roots using the shared UI styles. */
    readonly indicator?: TemplateResult;
}
/** Which saved order to use. Session pins belong to a workspace; a catalog row's `pinned` covers every pin scope. */
export type PluginNavigationOrderScope = {
    readonly kind: "projects";
} | {
    readonly kind: "workspaces";
    readonly projectId: string;
} | {
    readonly kind: "session-pins";
    readonly projectId: string;
    readonly workspaceId: string;
};
/** Pointer and touch reordering for a list owned by a Lit component. @since 6.0 */
export interface ListReorderCapabilityV1 {
    /** Whether controllers support `itemList` for multiple lists sharing a scroller. */
    readonly supportsScopedLists?: true;
    readonly createController: <Row extends {
        readonly id: string;
    }>(host: Pick<LitElement, "addController" | "renderRoot" | "requestUpdate">, options: ListReorderOptions<Row>) => ListReorderInteraction<Row>;
}
export interface ListReorderOptions<Row> {
    readonly items: () => readonly Row[];
    readonly enabled: () => boolean;
    readonly onDrop: (row: Row, neighbor: Row, placement: "before" | "after") => void;
    readonly onStart?: () => void;
    readonly label: (row: Row) => string;
    /** A selector for this list's scroller. Defaults to .list-body. */
    readonly listSelector?: string;
    /** The active list when several lists share one scroller. Only items in this list can receive drops. */
    readonly itemList?: () => HTMLElement | null;
    /** Optional dedicated drag handle within each row. */
    readonly handleSelector?: string;
}
export interface ListReorderInteraction<Row> {
    readonly draggingId: string | undefined;
    readonly announcement: string;
    readonly begin: (event: PointerEvent, row: Row) => void;
    readonly handleLostPointerCapture: (event: PointerEvent) => void;
    readonly consumeClick: () => boolean;
    readonly cancel: () => void;
    readonly rowClass: (id: string) => string;
}
export interface PluginNavigationOrderMove {
    readonly id: string;
    readonly neighborId: string;
    readonly placement: "before" | "after";
}
/** The order people save in the host's own navigation. Reusing it is optional. */
export interface PluginNavigationOrder {
    /** Read the saved order from the machine. Call from an event handler or component lifecycle, not render. */
    readonly load: (scope: PluginNavigationOrderScope) => Promise<void>;
    /**
     * The last loaded order, or undefined before the first load. Put these IDs first and keep catalog order for the rest;
     * IDs can outlive their rows. The host rerenders panels and labels when an order changes.
     */
    readonly ids: (scope: PluginNavigationOrderScope) => readonly string[] | undefined;
    /**
     * Persist a move within one scope. Both rows must exist; for session pins, both must already be pinned in this workspace.
     * Cancellation prevents a queued move from starting, but cannot undo a write already sent to the machine.
     * @since 6.0
     */
    readonly move: (scope: PluginNavigationOrderScope, move: PluginNavigationOrderMove, options?: PluginOperationOptionsV6) => Promise<void>;
}
/**
 * A hint to read the catalog again, not proof that it changed. Session writes made through this browser give one when
 * they settle, even if they fail. Changes made elsewhere can arrive late or not at all. `projects` covers the project list and every project's workspaces.
 * `sessions` can narrow the hint to a workspace, working directories, or a session ID. Ignore kinds you don't know; later minors can add some.
 */
export type PluginCatalogChange = {
    readonly kind: "projects";
    readonly projectId?: string;
} | {
    readonly kind: "sessions";
    readonly sessionId?: string;
    readonly workspace?: PluginWorkspaceSelection;
    readonly cwds?: readonly string[];
};
export type PluginNavigationRowTarget = {
    readonly kind: "project";
    readonly projectId: string;
} | {
    readonly kind: "workspace";
    readonly projectId: string;
    readonly workspaceId: string;
} | {
    readonly kind: "session";
    readonly projectId: string;
    readonly workspaceId: string;
    readonly sessionId: string;
};
/** Contributed labels for one workspace and its sessions. Render them outside the row's own button. */
export interface PluginNavigationRowLabels {
    readonly workspace: () => readonly TemplateResult[];
    readonly session: (session: PluginSessionSnapshot) => readonly TemplateResult[];
}
/** Rolled-up status of the work under a project or workspace. @since 6.0 */
export interface PluginNavigationRowAttention {
    /** True when a session is working below this row, independent of the displayed cue. */
    readonly busy: boolean;
    readonly unread: boolean;
    readonly needsInput: boolean;
    readonly work: "session" | "terminal" | "idle";
}
/** The project and workspace rows currently loaded in this browser, not the machine's catalog. @since 6.0 */
export interface PluginBrowserNavigationRows {
    readonly projects: readonly (PluginCatalogProject & {
        readonly attention: PluginNavigationRowAttention;
    })[];
    readonly loadingProjects: boolean;
    readonly project?: {
        readonly id: string;
        readonly loadingWorkspaces: boolean;
        /** False for an ordinary folder that does not need workspace selection. */
        readonly workspaceSelectionVisible: boolean;
        readonly workspaces: readonly (Pick<PluginCatalogWorkspace, "id" | "projectId" | "path" | "label" | "isMain"> & {
            readonly attention: PluginNavigationRowAttention;
            /** If present, the native row menu can show the removal command's output. */
            readonly removalStatus?: "removing" | "failed";
        })[];
    };
}
/** Native navigation-row UI for the selected machine, available to any machine-targeted v6 caller. */
export interface PluginNavigationRows {
    /** Read during render. The host rerenders contributions as browser navigation state changes. @since 6.0 */
    readonly getSnapshot: () => PluginBrowserNavigationRows;
    /** Read live rolled-up attention on the selected machine, even for rows not loaded in this browser. Check availability on older hosts. */
    readonly attention?: (target: Exclude<PluginNavigationRowTarget, {
        readonly kind: "session";
    }>) => PluginNavigationRowAttention;
    /** Render contributed labels for a loaded workspace or a live session. Unknown or unloaded rows give no labels. @since 6.0 */
    readonly currentLabels: (target: Extract<PluginNavigationRowTarget, {
        readonly kind: "workspace" | "session";
    }>) => readonly TemplateResult[];
    /** The enabled creation action in the currently selected project, if the host offers one. */
    readonly workspaceCreation: (projectId: string) => {
        readonly id: string;
        readonly title: string;
    } | undefined;
    /** Invoke that creation action if the project and action are still current. Resolves at dispatch. */
    readonly createWorkspace: (projectId: string, actionId: string, options?: PluginOperationOptionsV6) => Promise<void>;
    /** Open a project, or a workspace already listed for the current project, following native focus and mobile navigation. */
    readonly open: (target: Exclude<PluginNavigationRowTarget, {
        readonly kind: "session";
    }>, options?: PluginOperationOptionsV6) => Promise<void>;
    /**
     * Start a session in a workspace row, as the host's own control does: selects the workspace and opens Chat. Resolves at
     * dispatch, not at creation. For the workspace already selected, `selection.startSession` does the same.
     */
    readonly startSession: (target: PluginWorkspaceSelection, options?: PluginOperationOptionsV6) => Promise<void>;
    /** Toggle the host menu without selecting the row. The host maintains the button's `aria-expanded` state. */
    readonly openActions: (target: PluginNavigationRowTarget, anchor: HTMLButtonElement, options?: PluginOperationOptionsV6 & {
        readonly order?: "host";
    }) => void;
    /** Resolve a workspace without selecting it. The renderers return an empty list when there are no labels. */
    readonly resolveLabels: (target: PluginWorkspaceSelection, options?: PluginOperationOptionsV6) => Promise<PluginNavigationRowLabels>;
}
export interface PluginMachineHelpers {
    /** Read projects, workspaces and saved sessions. */
    readonly catalog: PluginCatalog;
    /**
     * Learn when to read the catalog again. Reported for the selected machine only. Call the returned function to stop;
     * the subscription also ends with these helpers.
     */
    readonly onCatalogChange: (listener: (change: PluginCatalogChange) => void, options?: PluginOperationOptionsV6) => () => void;
    readonly projects: PluginProjectsV6;
    readonly sessions: PluginSessionsV6;
    readonly order: PluginNavigationOrder;
    readonly navigationRows: PluginNavigationRows;
    readonly lifecycle: MachineLifecycle;
    /** Only the calling plugin's paired backend, on its own machine. Use `forScope` for project and workspace requests. */
    readonly backend?: PluginBackend;
    /** Available only with an active Terminal provider supporting machine maintenance. */
    readonly maintenanceTerminal?: MaintenanceTerminal;
}
/** Browser-wide commands. They need no target. */
export interface PluginBrowserControls {
    readonly openActionPalette: () => Promise<void>;
    readonly openSettings: () => Promise<void>;
    readonly openThemePicker: () => Promise<void>;
    /** Open the selected machine's session cleanup dialog without requiring a workspace. */
    readonly openSessionCleanup: () => Promise<void>;
    readonly configureAuth: () => Promise<void>;
    readonly logoutAuth: () => Promise<void>;
    readonly addMachine: () => Promise<void>;
    readonly addProject: () => Promise<void>;
    readonly selectMainView: (view: "navigation" | "chat" | "workspace") => Promise<void>;
    readonly refreshAppData: () => Promise<void>;
    readonly reloadPage: () => Promise<void>;
}
/**
 * Commands on what the browser currently shows. Each needs the IDs named by its group, and only those have to still be
 * selected: a workspace label can start a session whichever chat is open. Rejects with `unavailable` when the target
 * lacks an ID or the conversation doesn't support the command now, or `not-selected` when a needed ID is no longer
 * selected. Commands that open something resolve once it is open; anything that fails there later is shown there.
 */
export interface PluginSelectionControls {
    readonly checkForPiWebUpdates: () => Promise<void>;
    /** Re-list the project's workspaces without navigating. */
    readonly refreshProjectWorkspaces: () => Promise<void>;
    readonly selectWorkspaceTool: (tool: QualifiedContributionId) => Promise<void>;
    /** Invalidate plugin workspace-panel data, optionally targeting one qualified panel ID. */
    readonly refreshWorkspacePanels: (panelId?: QualifiedContributionId) => Promise<void>;
    /** Resolves when the new chat opens, before the machine has created it. */
    readonly startSession: () => Promise<void>;
    /** Fork at a loaded, durable entry of the selected conversation after checking fresh history. */
    readonly fork: (entryId: string) => Promise<PluginHistoryResultV6>;
    /** Go back to a loaded, durable entry, with the same draft safeguards as message actions. */
    readonly goBack: (entryId: string) => Promise<PluginHistoryResultV6>;
    readonly focusPrompt: () => Promise<void>;
    readonly openModelPicker: () => Promise<void>;
    readonly openThinkingLevelPicker: () => Promise<void>;
    readonly reloadSession: () => Promise<void>;
    /** Archive the open chat as its own button does: moves to the next chat, and discards an unsaved one. */
    readonly archiveSession: () => Promise<void>;
    /** Stop the open chat as its own button does. The host UI also shows a failure. */
    readonly stopActiveWork: () => Promise<void>;
}
/**
 * The same helpers in every callback. Which optional handles are present depends on the target and the installed
 * providers, never on the kind of contribution.
 */
export interface PluginCallbackHelpers {
    readonly target: PluginCallbackTarget;
    /**
     * Renderers, file previewers, highlighting and composer controls: aborted when that render, run or mount ends.
     * Everything else, including panels, labels and actions: aborted with the plugin, so work can outlive a closed panel.
     * Use mountSignal to stop work tied to a panel mount. Eligibility checks run before any mount; don't keep their helpers.
     * Never reports selection changes.
     */
    readonly signal: AbortSignal;
    /** Plugin lifetime, independent of the current render or operation. */
    readonly lifetimeSignal: AbortSignal;
    /**
     * Present while rendering panels, controls, renderers and highlighting. Ends on unmount or replacement. A panel gets the
     * same object on every render of one mount, and a new one after it is closed or its workspace changes. Switching chats
     * is not a remount.
     */
    readonly mountSignal?: AbortSignal;
    /** Plugin-lifetime lookup, equivalent to activation.helpersFor. */
    readonly backgroundFor: PluginHelpersFor;
    /** Current browser state, independent of the captured target. */
    readonly state: PluginStateV6;
    /**
     * Observe resource invalidations for the captured workspace, not panel refreshes. Requires a workspace. File changes
     * made through this browser are reported for any workspace; agent activity only while the workspace is selected.
     */
    readonly onWorkspaceInvalidation: (listener: (event: WorkspaceInvalidation) => void | Promise<void>, options?: PluginOperationOptionsV6) => () => void;
    /** Present when the target has a machine. */
    readonly machine?: PluginMachineHelpers;
    /** Present when the host has verified the target's workspace. Use `for(target)` when only its IDs are known. */
    readonly files?: PluginWorkspaceFilesV6;
    /** Present with a verified workspace and an active Terminal provider. */
    readonly terminal?: WorkspacePanelTerminal;
    /** Present when the target is the selected, unarchived conversation. */
    readonly prompt?: PluginPromptEditorV6;
    readonly browser: PluginBrowserControls;
    readonly selection: PluginSelectionControls;
    /**
     * A complete destination defaults to the captured machine. A patch requires every ID in the target to still match
     * the URL; IDs the target lacks are not checked. A known application panel
     * also accepts a query without a workspace.
     */
    readonly navigate: PluginNavigate;
    /** Request a browser render; not a file, panel-query, or history mutation. */
    readonly requestRender: () => void;
    /** These helpers for another target, without changing browser selection. Ends with this callback's signal. */
    readonly for: PluginHelpersFor;
}
/**
 * Get helpers for any target. Every host-issued target can be passed back here.
 * Pass a signal to shorten the lifetime of the lookup and the returned handles.
 * The workspace is looked up; an unknown one rejects with `unavailable`. Session IDs are
 * not looked up, so operations on an unknown session reject instead. The calling plugin must be active on the target's
 * machine: hosts currently activate plugins for the selected machine only, and reject others with `unavailable`.
 */
export interface PluginHelpersFor {
    (target: PluginConversationTarget, options?: PluginOperationOptionsV6): Promise<PluginConversationCallbackHelpers>;
    (target: PluginWorkspaceTarget, options?: PluginOperationOptionsV6): Promise<PluginWorkspaceCallbackHelpers>;
    (target: PluginTranscriptTarget, options?: PluginOperationOptionsV6): Promise<PluginTranscriptCallbackHelpers>;
    (target: PluginMachineTarget, options?: PluginOperationOptionsV6): Promise<PluginMachineCallbackHelpers>;
    (target: PluginCallbackTarget, options?: PluginOperationOptionsV6): Promise<PluginCallbackHelpers>;
}
export interface PluginMachineCallbackHelpers extends PluginCallbackHelpers {
    readonly target: PluginMachineTarget;
    readonly machine: PluginMachineHelpers;
}
export interface PluginWorkspaceCallbackHelpers extends PluginMachineCallbackHelpers {
    readonly target: PluginWorkspaceTarget;
    readonly files: PluginWorkspaceFilesV6;
}
export interface PluginConversationCallbackHelpers extends PluginWorkspaceCallbackHelpers {
    readonly target: PluginConversationTarget;
}
export interface PluginTranscriptCallbackHelpers extends PluginMachineCallbackHelpers {
    readonly target: PluginTranscriptTarget;
}
export interface PluginRuntimeContextV6 {
    readonly state: PluginStateSnapshotV6;
    readonly helpers: PluginCallbackHelpers;
}
export interface PluginActionV6 {
    id: LocalContributionId;
    title: string;
    description?: string;
    shortcut?: string;
    /** Former qualified action IDs whose saved shortcut preference should still apply. */
    shortcutAliases?: QualifiedContributionId[];
    group?: string;
    /** The first enabled workspace-create action also appears as a + in the Workspaces heading. */
    placement?: "workspace-create";
    enabled?: (context: PluginRuntimeContextV6) => boolean;
    /** Explain why a disabled action is visible but unavailable. */
    disabledReason?: (context: PluginRuntimeContextV6) => string | undefined;
    run: (context: PluginRuntimeContextV6) => void | Promise<void>;
}
/** Contribution-scoped address-bar state for deep links and browser history. */
export interface PluginPanelNavigationV6 {
    readonly contributionId: QualifiedContributionId;
    readonly query: Readonly<Record<string, string | readonly string[]>>;
    /** Null or undefined removes the key. */
    readonly set: (key: string, value: ContributionQueryValue | undefined | null, options?: {
        replace?: boolean | undefined;
    }) => void;
    /** Update several local keys in one history entry. Null or undefined removes a key. */
    readonly patch: (values: Readonly<Record<string, ContributionQueryValue | undefined | null>>, options?: {
        replace?: boolean | undefined;
    }) => void;
}
export interface ApplicationPanelContextV6 {
    readonly machine: PluginMachine;
    readonly state: PluginStateSnapshotV6;
    /** Present only when a workspace is selected on this machine. */
    readonly workspace?: Workspace;
    /** Without a workspace, present only for the selected or default panel. */
    readonly navigation?: PluginPanelNavigationV6;
    readonly helpers: PluginMachineCallbackHelpers;
}
/** A tool tab that does not require a workspace. */
export interface ApplicationPanelContributionV6 {
    id: LocalContributionId;
    title: string;
    icon?: TemplateResult;
    order?: number;
    visible?: (context: ApplicationPanelContextV6) => boolean;
    badge?: (context: ApplicationPanelContextV6) => string | number | TemplateResult | undefined;
    /** Refreshes the panel after navigation restore or manual invalidation. */
    onInvalidate?: (context: ApplicationPanelContextV6) => void | Promise<void>;
    render: (context: ApplicationPanelContextV6) => TemplateResult;
}
/** The shell's viewport and optional coordination for panels that show native navigation groups. @since 6.0 */
export type SidebarPanelLayoutV6 = {
    readonly focusNeighbor: (from: SidebarFocusTarget, direction: -1 | 1) => void;
    readonly cancelFocus: () => void;
} & ({
    readonly kind: "desktop";
} | {
    readonly kind: "mobile";
    /** The shell's current group request. Missing when another surface, such as Machines, is open. */
    readonly expandedGroup?: SidebarFocusTarget;
    /** Toggle a group in the mobile shell, coordinating with the browser's Machines section. */
    readonly toggleGroup: (group: SidebarFocusTarget) => void;
});
/** Input for the visible primary sidebar panel. Helpers target the machine, even with nothing selected. */
export interface SidebarPanelContextV6 {
    readonly machine: PluginMachine;
    readonly state: PluginStateSnapshotV6;
    readonly helpers: PluginMachineCallbackHelpers;
    /** Panels may ignore shell group requests and implement a different layout. @since 6.0 */
    readonly layout?: SidebarPanelLayoutV6;
}
/** Host commands that focus one kind of row name it, so the panel can choose the closest match. */
export type SidebarFocusTarget = "projects" | "workspaces" | "sessions";
/** A selectable primary sidebar panel. The host owns the header and switcher. Its ID is a browser preference, not a route. */
export interface SidebarPanelContributionV6 {
    id: LocalContributionId;
    title: string;
    /** Switcher icon. Without one the host shows the title's first character. */
    icon?: TemplateResult;
    render: (context: SidebarPanelContextV6) => TemplateResult;
    /** Move focus inside the mounted body. Return false to focus the body itself. */
    focus?: (body: HTMLElement, target?: SidebarFocusTarget) => boolean | Promise<boolean>;
    /** Load archives via the catalog on demand. The browser list may omit unselected archived sessions. @since 6.0 */
    deferArchivedSessions?: true;
    /** Restrict automatic selection to visible rows in the proposed list. Does not affect explicit navigation. Return undefined to defer to the host. @since 6.0 */
    visibleSessionIds?: (body: HTMLElement, list: PluginBrowserSessionList) => readonly string[] | undefined;
}
export interface WorkspacePanelContextV6 {
    readonly machine: PluginMachine;
    readonly workspace: Workspace;
    readonly state: PluginStateSnapshotV6;
    readonly navigation: PluginPanelNavigationV6;
    readonly helpers: PluginWorkspaceCallbackHelpers;
}
export interface WorkspacePanelContributionV6 {
    id: LocalContributionId;
    title: string;
    icon?: TemplateResult;
    order?: number;
    visible?: (context: WorkspacePanelContextV6) => boolean;
    /** Return a deep-link query to open a workspace-relative file, or undefined if unsupported. */
    fileOpenQuery?: (context: WorkspacePanelContextV6, path: string) => Readonly<Record<string, ContributionQueryValue>> | undefined;
    badge?: (context: WorkspacePanelContextV6) => string | number | TemplateResult | undefined;
    /** Fixed workspace resources whose automatic invalidations this contribution receives. */
    invalidationResources?: readonly WorkspaceResource[];
    /** Called for manual panel invalidation or a declared resource invalidation. */
    onInvalidate?: (context: WorkspacePanelContextV6, invalidation?: WorkspaceInvalidation) => void | Promise<void>;
    render: (context: WorkspacePanelContextV6) => TemplateResult;
}
export interface WorkspaceLabelContextV6 {
    readonly machine: PluginMachine;
    readonly workspace: Workspace;
    readonly state: PluginStateSnapshotV6;
    readonly helpers: PluginWorkspaceCallbackHelpers;
}
export interface WorkspaceLabelContributionV6 {
    id: LocalContributionId;
    order?: number;
    visible?: (context: WorkspaceLabelContextV6) => boolean;
    items: (context: WorkspaceLabelContextV6) => WorkspaceLabelItem[];
}
export interface SessionLabelContextV6 {
    readonly machine: PluginMachine;
    readonly workspace: Workspace;
    /** Basic detached row snapshot, not necessarily state.selectedSession. */
    readonly session: Readonly<PluginSelectedSession>;
    readonly state: PluginStateSnapshotV6;
    readonly helpers: PluginConversationCallbackHelpers;
}
/** Indicators on session-list rows only. Callbacks are synchronous and side-effect-free. */
export interface SessionLabelContributionV6 {
    id: LocalContributionId;
    order?: number;
    visible?: (context: SessionLabelContextV6) => boolean;
    items: (context: SessionLabelContextV6) => SessionLabelItem[];
}
/** Inputs for synchronous, side-effect-free availability checks. */
export interface MessageActionAvailabilityContextV6 {
    readonly machine: Readonly<PluginMachine>;
    readonly session: Readonly<PluginSelectedSession & {
        busy: boolean;
    }>;
    readonly message: MessageActionMessageV5;
    readonly helpers: PluginTranscriptCallbackHelpers;
}
export interface MessageActionContextV6 extends MessageActionAvailabilityContextV6 {
    readonly workspace?: Workspace;
    /** Guarded, fresh-history operations on this message; confirmation is the plugin's choice. */
    readonly history: {
        readonly fork: () => Promise<PluginHistoryResultV6>;
        readonly goBack: () => Promise<PluginHistoryResultV6>;
    };
}
export interface DisplayedMessageActionAvailabilityContextV6 {
    readonly machine: Readonly<PluginMachine>;
    readonly session: Readonly<PluginSelectedSession & {
        busy: boolean;
    }>;
    readonly message: DisplayedMessageActionMessage;
    readonly helpers: PluginTranscriptCallbackHelpers;
}
export interface DisplayedMessageActionContextV6 extends DisplayedMessageActionAvailabilityContextV6 {
    readonly workspace?: Workspace;
}
interface MessageActionDefinitionV6<AvailabilityContext, Context> {
    id: LocalContributionId;
    title: string;
    icon?: TemplateResult;
    /** Defaults to title. Synchronous and side-effect-free, like availability checks. */
    ariaLabel?: (context: AvailabilityContext) => string;
    /** Checks run only when their message/session inputs or active contributions change. No I/O. */
    visible?: (context: AvailabilityContext) => boolean;
    enabled?: (context: AvailabilityContext) => boolean;
    /** Plugin-defined workflow; the host does not add a confirmation. */
    run: (context: Context) => MessageActionResult | Promise<MessageActionResult>;
}
export type MessageActionContributionV6 = (MessageActionDefinitionV6<MessageActionAvailabilityContextV6, MessageActionContextV6> & {
    /** The default: an identified transcript entry with guarded history operations. */
    target?: "entry";
}) | (MessageActionDefinitionV6<DisplayedMessageActionAvailabilityContextV6, DisplayedMessageActionContextV6> & {
    /** Displayed text, including streaming messages without an entry. No history operations. */
    target: "display";
});
export interface ComposerModelControlContextV6 {
    readonly model: {
        readonly provider: string;
        readonly id: string;
    };
    readonly helpers: PluginConversationCallbackHelpers & {
        readonly prompt: PluginPromptEditorV6;
    };
}
export interface ComposerModelControlContributionV6 {
    readonly id: LocalContributionId;
    /** Return a fresh, detached control for the active model, or omit it with undefined. */
    readonly create: (context: ComposerModelControlContextV6) => HTMLElement | undefined;
}
/** The target gains conversation or workspace IDs only when the host knows them, never from text or a path. */
export interface ContentRendererRequestV6 {
    readonly text: string;
    readonly language?: string;
    readonly filePath?: string;
    readonly truncated?: boolean;
    readonly helpers: PluginMachineCallbackHelpers;
}
export interface ContentRendererInputV6 {
    readonly text: string;
    readonly language?: string;
    readonly filePath?: string;
    /** Report asynchronous failure; calls from obsolete renders are ignored. */
    readonly fail: (error: unknown) => void;
    readonly helpers: PluginMachineCallbackHelpers;
}
export interface ContentRendererContributionV6 {
    id: LocalContributionId;
    /** Human-readable name used for renderer view buttons. */
    title?: string;
    languages?: readonly string[];
    /** Extensions without a leading dot, matched case-insensitively. */
    fileExtensions?: readonly string[];
    /** Defaults to manual: render is not called until the user chooses Render. */
    renderMode?: "manual" | "automatic";
    /** Synchronous eligibility; replaces absent selectors or further restricts declared selectors. */
    supports?(request: ContentRendererRequestV6): boolean;
    /**
     * Synchronous Lit template; own async work in a component and honor `helpers.signal`.
     *
     * A view switch keeps the previous content height so a short loading state
     * does not move the transcript. Dispatch bubbling, composed
     * `content-layout-pending` from the preview while its settled size is not yet
     * in the document, then `content-layout-settled` once that size is committed.
     * Send pending before the next animation frame after mounting; otherwise the
     * host releases the hold on that frame. Leaving the view or calling `fail`
     * also releases it on the next frame, without waiting for settlement. An
     * aborted render that stays selected and has already reported pending keeps
     * the hold until it settles, fails, or the reader leaves.
     */
    render(input: ContentRendererInputV6): TemplateResult;
}
export interface FilePreviewerRequestV6 {
    readonly file: Readonly<FileContentResponse>;
    /** Carries the caller's workspace IDs, but no `files` or `terminal` during eligibility checks. */
    readonly helpers: PluginMachineCallbackHelpers & {
        readonly target: PluginWorkspaceTarget;
    };
}
export interface FilePreviewerInputV6 {
    readonly file: Readonly<FileContentResponse>;
    /** Read the previewed bytes through this; the caller can supply its own source. */
    readonly previewFiles: WorkspaceFilesContextValue;
    /** Report asynchronous failure; calls from obsolete renders are ignored. */
    readonly fail: (error: unknown) => void;
    /** `files` is present only when `previewFiles` came from the host. For the target's workspace, use `for(target)`. */
    readonly helpers: PluginMachineCallbackHelpers & {
        readonly target: PluginWorkspaceTarget;
    };
}
export interface FilePreviewerContributionV6 {
    id: LocalContributionId;
    title: string;
    /** Extensions without a leading dot, matched case-insensitively. */
    fileExtensions?: readonly string[];
    /** Exact MIME types or type/* wildcards. */
    mimeTypes?: readonly string[];
    /** Replaces absent selectors or further restricts declared selectors. */
    supports?(request: FilePreviewerRequestV6): boolean;
    renderMode?: "manual" | "automatic";
    render(input: FilePreviewerInputV6): TemplateResult;
}
export interface SyntaxHighlighterInputV6 {
    readonly text: string;
    readonly helpers: PluginMachineCallbackHelpers;
}
export interface SyntaxHighlighterContributionV6 {
    id: LocalContributionId;
    languages?: readonly string[];
    /** Extensions without a leading dot, matched case-insensitively. */
    fileExtensions?: readonly string[];
    highlight(input: SyntaxHighlighterInputV6): readonly SyntaxHighlightToken[] | Promise<readonly SyntaxHighlightToken[]>;
}
export interface MarkdownExtensionContextV6 {
    readonly helpers: PluginMachineCallbackHelpers;
}
/**
 * Synchronous, deterministic syntax extension. The engine is shared by a machine's documents, so helpers have no
 * document scope. Output may be cached by raw token text: identical text must produce identical output. The first
 * matching contribution in discovery/declaration order wins. Keep callbacks cheap and free of host effects.
 */
export interface MarkdownExtensionContributionV6 {
    readonly id: LocalContributionId;
    readonly level: "inline" | "block";
    /** Earliest possible match, as a UTF-16 offset; undefined when absent. */
    start(source: string, context: MarkdownExtensionContextV6): number | undefined;
    /** Return only complete syntax at the start of source, otherwise undefined. */
    tokenize(source: string, context: MarkdownExtensionContextV6): MarkdownExtensionToken | undefined;
    /** Presentation HTML, sanitized by the host; never a Promise or a DOM node. Escape untrusted text. */
    render(token: Readonly<MarkdownExtensionToken>, context: MarkdownExtensionContextV6): string;
}
export interface TranscriptToolRendererInputV6 {
    readonly entry: TranscriptToolEntry;
    /** Report asynchronous failure; calls from obsolete renders are ignored. */
    readonly fail: (error: unknown) => void;
    readonly helpers: PluginTranscriptCallbackHelpers;
}
export interface TranscriptMessageRendererInputV6 {
    readonly entry: TranscriptMessageEntry;
    /** Report asynchronous failure; calls from obsolete renders are ignored. */
    readonly fail: (error: unknown) => void;
    readonly helpers: PluginTranscriptCallbackHelpers;
}
/** Render synchronously; undefined retains the host's generic view, without continuing the chain. */
export interface TranscriptToolRendererV6 {
    /** Defaults to activity. Standalone keeps the entry outside collapsed activity, including its fallback. */
    readonly placement?: "activity" | "standalone";
    render(input: TranscriptToolRendererInputV6): TemplateResult | undefined;
}
export interface TranscriptToolResolverContextV6 {
    /** Resolution precedes mounting: the signal follows the plugin, and there is no entry payload. */
    readonly helpers: PluginTranscriptCallbackHelpers;
}
/** Tools resolve in discovery order; custom messages use the first exact customType match. */
export type TranscriptRendererContributionV6 = {
    id: LocalContributionId;
    target: "tool";
    /** Resolve synchronously; return next() to delegate, or undefined to keep the host's generic view. */
    resolve(toolName: string, next: () => TranscriptToolRendererV6 | undefined, context: TranscriptToolResolverContextV6): TranscriptToolRendererV6 | undefined;
} | {
    id: LocalContributionId;
    target: "custom-message";
    customType: string;
    render(input: TranscriptMessageRendererInputV6): TemplateResult | undefined;
};
export {};

import type { ApplicationPanelContext, ApplicationPanelContributionV5, ComposerModelControlContext, ComposerModelControlContribution, DisplayedMessageActionAvailabilityContext, DisplayedMessageActionContext, DisplayedMessageActionContribution, EntryMessageActionContribution, MachineLifecycle, MaintenanceTerminal, MessageActionAvailabilityContextV5, MessageActionContextV5, PluginActionV5, PluginActivationContext, PluginActivationResult, PluginBackend, PluginCatalog, PluginCapability, PluginContributionsV5, PluginNavigate, PluginProjects, PluginPromptEditor, PluginRuntimeContext, PluginSessionLifecycle, SessionLabelContext, SessionLabelContributionV5, WorkspaceFilesCapabilityV1, WorkspaceLabelContext, WorkspaceLabelContributionV5, WorkspacePanelContext, WorkspacePanelContributionV5, WorkspacePanelTerminal, ContentRendererContributionV5, ContentRendererInputV5, ContentRenderRequest, FilePreviewerContribution, FilePreviewerInput, FilePreviewRequest, SyntaxHighlighterContribution, MarkdownExtensionContribution, MarkdownExtensionToken, TranscriptRendererContribution, TranscriptRendererScope, TranscriptToolRenderer, TranscriptToolRendererInput, TranscriptMessageRendererInput } from "./plugin-api.js";
/** Browser v6 shares host helpers across contribution callbacks. The server API is independent. */
export interface PiWebPluginV6 {
    apiVersion: 6;
    name: string;
    requires?: readonly PluginCapability[];
    activate(context: PluginActivationContextV6): PluginActivationResultV6 | Promise<PluginActivationResultV6>;
}
export type PluginActivationContextV6 = Omit<PluginActivationContext, "apiVersion" | "localization" | "selection"> & Required<Pick<PluginActivationContext, "localization" | "selection">> & {
    readonly apiVersion: 6;
};
export type PluginActivationResultV6 = Omit<PluginActivationResult, "contributions"> & {
    contributions: PluginContributionsV6;
};
export interface PluginContributionsV6 extends Omit<PluginContributionsV5, "actions" | "applicationPanels" | "workspacePanels" | "workspaceLabels" | "sessionLabels" | "messageActions" | "composerModelControls" | "contentRenderers" | "filePreviewers" | "syntaxHighlighters" | "markdownExtensions" | "transcriptRenderers"> {
    actions?: PluginActionV6[];
    applicationPanels?: ApplicationPanelContributionV6[];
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
}
/** Target of the callback, not a lookup of the browser's current selection. */
export interface PluginCallbackTarget {
    readonly machineId?: string;
    readonly projectId?: string;
    readonly workspaceId?: string;
    readonly sessionId?: string;
}
export interface PluginWorkspaceTarget {
    readonly machineId: string;
    readonly projectId: string;
    readonly workspaceId: string;
}
export interface PluginConversationTarget extends PluginWorkspaceTarget {
    readonly sessionId: string;
}
/** Methods throw on an absent, unready, stale, or revoked target. Chip operations
 * do not require the text editor to be mounted. Already-staged chips are not
 * removed when the handle is revoked.
 */
export interface PluginPromptEditorV6 extends Required<PluginPromptEditor> {
    /** Replace the current selection or insert at the cursor in the captured editor. */
    readonly insertText: PluginPromptEditor["insertText"];
    /** Read the captured editor. An empty string means the draft is empty. */
    readonly getText: PluginPromptEditor["getText"];
    /** Null means the captured editor is ready but has no selection. */
    readonly getSelection: PluginPromptEditor["getSelection"];
    /** Stage or replace one plugin-owned chip; does not submit the draft. */
    readonly setChip: NonNullable<PluginPromptEditor["setChip"]>;
    /** Withdraw a chip without notification. An unknown chip ID is harmless. */
    readonly removeChip: NonNullable<PluginPromptEditor["removeChip"]>;
}
/** Full current file facade. Revocation prevents new work, not a write already accepted by the host. */
export type PluginWorkspaceFilesV6 = Required<WorkspaceFilesCapabilityV1>;
export interface PluginMachineHelpers {
    readonly catalog: PluginCatalog;
    readonly projects: PluginProjects;
    readonly sessions: Required<PluginSessionLifecycle>;
    readonly lifecycle: MachineLifecycle;
    /** Only the calling plugin's paired backend, on its own machine. */
    readonly backend?: PluginBackend;
    /** Available only with an active Terminal provider supporting machine maintenance. */
    readonly maintenanceTerminal?: MaintenanceTerminal;
}
/** Browser-wide commands. These affect the browser, not the callback's workspace or conversation. */
export type PluginBrowserControls = Pick<PluginRuntimeContext, "openActionPalette" | "openThemePicker" | "configureAuth" | "logoutAuth" | "addProject" | "selectMainView" | "reloadPage" | "refreshAppData">;
/** Commands affecting the selected UI. Require the callback's complete target to still be selected. */
export type PluginSelectionControls = Required<Pick<PluginRuntimeContext, "focusPrompt" | "selectWorkspaceTool" | "refreshWorkspacePanels" | "refreshProjectWorkspaces" | "checkForPiWebUpdates" | "startSession" | "archiveSession" | "stopActiveWork">>;
/** Shared host operations. Availability depends on target and lifetime, not the contribution kind. */
export interface PluginCallbackHelpers {
    readonly target: PluginCallbackTarget;
    readonly signal: AbortSignal;
    readonly machine?: PluginMachineHelpers;
    readonly files?: PluginWorkspaceFilesV6;
    readonly prompt?: PluginPromptEditorV6;
    readonly terminal?: WorkspacePanelTerminal;
    readonly browser: PluginBrowserControls;
    readonly selection: PluginSelectionControls;
    /** Complete navigation defaults to the captured machine. Patch requires the captured target to still match the URL. */
    readonly navigate: PluginNavigate;
    /** Request a browser render; not a file, panel-query, or history mutation. */
    readonly requestRender: () => void;
    /** Resolve the exact registered workspace; does not change browser selection. */
    readonly filesFor: (target: PluginWorkspaceTarget) => Promise<PluginWorkspaceFilesV6>;
    /** The exact ready conversation must be selected. Never creates or navigates to a conversation. */
    readonly promptFor: (target: PluginConversationTarget) => PluginPromptEditorV6;
}
type WithInput<Definition, Keys extends keyof Definition, Input> = Omit<Definition, Keys> & {
    [Key in keyof Pick<Definition, Keys>]: RebindInput<Definition[Key], Input>;
};
type RebindInput<Callback, Input> = Callback extends (context: never, ...args: infer Args) => infer Result ? (context: Input, ...args: Args) => Result : Callback;
type SharedAliases = keyof PluginBrowserControls | "navigate" | "prompt" | "files" | "terminal" | "projects" | "maintenanceTerminal" | "host";
type SharedContext<Base, Helpers extends PluginCallbackHelpers = PluginCallbackHelpers> = Omit<Base, SharedAliases> & {
    readonly helpers: Helpers;
};
type MachineCallbackHelpers = PluginCallbackHelpers & {
    readonly target: PluginCallbackTarget & {
        readonly machineId: string;
    };
    readonly machine: PluginMachineHelpers;
};
type WorkspaceCallbackHelpers = MachineCallbackHelpers & {
    readonly target: PluginWorkspaceTarget & PluginCallbackTarget;
    readonly files: PluginWorkspaceFilesV6;
};
export type PluginRuntimeContextV6 = SharedContext<Pick<PluginRuntimeContext, "state">>;
export type ApplicationPanelContextV6 = SharedContext<ApplicationPanelContext, MachineCallbackHelpers>;
export type WorkspacePanelContextV6 = SharedContext<WorkspacePanelContext, WorkspaceCallbackHelpers>;
export type WorkspaceLabelContextV6 = SharedContext<WorkspaceLabelContext, WorkspaceCallbackHelpers>;
export type SessionLabelContextV6 = SharedContext<SessionLabelContext, WorkspaceCallbackHelpers & {
    readonly target: PluginConversationTarget;
}>;
type MessageCallbackHelpers = MachineCallbackHelpers & {
    readonly target: {
        readonly sessionId: string;
    };
};
export type MessageActionAvailabilityContextV6 = SharedContext<MessageActionAvailabilityContextV5, MessageCallbackHelpers>;
export type MessageActionContextV6 = SharedContext<Omit<MessageActionContextV5, "catalog" | "sessions" | "backend">, MessageCallbackHelpers>;
export type DisplayedMessageActionAvailabilityContextV6 = SharedContext<DisplayedMessageActionAvailabilityContext, MessageCallbackHelpers>;
export type DisplayedMessageActionContextV6 = SharedContext<DisplayedMessageActionContext, MessageCallbackHelpers>;
export type PluginActionV6 = WithInput<PluginActionV5, "enabled" | "disabledReason" | "run", PluginRuntimeContextV6>;
export type ApplicationPanelContributionV6 = WithInput<ApplicationPanelContributionV5, "visible" | "badge" | "render" | "onInvalidate", ApplicationPanelContextV6>;
export type WorkspacePanelContributionV6 = WithInput<WorkspacePanelContributionV5, "visible" | "badge" | "render" | "fileOpenQuery" | "onInvalidate", WorkspacePanelContextV6>;
export type WorkspaceLabelContributionV6 = WithInput<WorkspaceLabelContributionV5, "visible" | "items", WorkspaceLabelContextV6>;
export type SessionLabelContributionV6 = WithInput<SessionLabelContributionV5, "visible" | "items", SessionLabelContextV6>;
export type MessageActionContributionV6 = WithInput<WithInput<EntryMessageActionContribution, "visible" | "enabled" | "ariaLabel", MessageActionAvailabilityContextV6>, "run", MessageActionContextV6> | WithInput<WithInput<DisplayedMessageActionContribution, "visible" | "enabled" | "ariaLabel", DisplayedMessageActionAvailabilityContextV6>, "run", DisplayedMessageActionContextV6>;
export type ContentRendererInputV6 = SharedContext<Required<Pick<ContentRendererInputV5, "machineId">> & ContentRendererInputV5, MachineCallbackHelpers>;
export type ContentRendererContributionV6 = WithInput<WithInput<ContentRendererContributionV5, "supports", SharedContext<Readonly<ContentRenderRequest>, MachineCallbackHelpers>>, "render", ContentRendererInputV6>;
export type FilePreviewerInputV6 = SharedContext<Omit<FilePreviewerInput, "backend">, MachineCallbackHelpers> & {
    /** Caller-supplied preview source. Unlike helpers.files, this does not establish a host workspace binding. */
    readonly previewFiles: FilePreviewerInput["files"];
};
export type FilePreviewerContributionV6 = WithInput<WithInput<FilePreviewerContribution, "supports", SharedContext<Readonly<FilePreviewRequest>, MachineCallbackHelpers>>, "render", FilePreviewerInputV6>;
export type SyntaxHighlighterContributionV6 = WithInput<SyntaxHighlighterContribution, "highlight", SharedContext<Parameters<SyntaxHighlighterContribution["highlight"]>[0], MachineCallbackHelpers>>;
/** The engine is machine-scoped, not document-scoped. Keep callbacks deterministic and free of host effects. */
export interface MarkdownExtensionContributionV6 extends Pick<MarkdownExtensionContribution, "id" | "level"> {
    start(source: string, context: MarkdownExtensionContextV6): number | undefined;
    tokenize(source: string, context: MarkdownExtensionContextV6): MarkdownExtensionToken | undefined;
    render(token: Readonly<MarkdownExtensionToken>, context: MarkdownExtensionContextV6): string;
}
export interface MarkdownExtensionContextV6 {
    readonly helpers: MachineCallbackHelpers;
}
export type TranscriptToolRendererInputV6 = SharedContext<Omit<TranscriptToolRendererInput, "backend">, MessageCallbackHelpers>;
export type TranscriptMessageRendererInputV6 = SharedContext<Omit<TranscriptMessageRendererInput, "backend">, MessageCallbackHelpers>;
export type TranscriptToolRendererV6 = WithInput<TranscriptToolRenderer, "render", TranscriptToolRendererInputV6>;
export interface TranscriptToolResolverContextV6 {
    readonly scope: TranscriptRendererScope;
    readonly helpers: MessageCallbackHelpers;
}
export type TranscriptRendererContributionV6 = (Omit<Extract<TranscriptRendererContribution, {
    target: "tool";
}>, "resolve"> & {
    /** No entry payload or mount signal is available during grouping. */
    resolve(toolName: string, next: () => TranscriptToolRendererV6 | undefined, context: TranscriptToolResolverContextV6): TranscriptToolRendererV6 | undefined;
}) | WithInput<Extract<TranscriptRendererContribution, {
    target: "custom-message";
}>, "render", TranscriptMessageRendererInputV6>;
export interface ComposerModelControlContextV6 extends Omit<ComposerModelControlContext, "backend"> {
    readonly helpers: PluginCallbackHelpers & {
        readonly target: PluginConversationTarget;
        readonly machine: PluginMachineHelpers;
        readonly files: PluginWorkspaceFilesV6;
        readonly prompt: PluginPromptEditorV6;
    };
}
export interface ComposerModelControlContributionV6 extends Omit<ComposerModelControlContribution, "create"> {
    readonly create: (context: ComposerModelControlContextV6) => HTMLElement | undefined;
}
export {};

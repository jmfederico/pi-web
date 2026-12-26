import type { TemplateResult } from "lit";
import type { FileIconThemeContribution, MachineLifecycle, PluginBackend, PluginCatalog, PluginNavigate, PluginProjects, PluginPromptEditor, PluginSelectedSession, PluginSelectionService, WorkspaceFileRequestOptions as PublicWorkspaceFileRequestOptions } from "../../../plugin-api";
import type { AppAction } from "../actions";
import type { DeleteWorkspaceDirectoryOptions, MoveWorkspaceDirectoryResponse } from "../../../shared/apiTypes";
import type { DeleteWorkspaceFileResponse, FileContentResponse, FileTreeResponse, JsonValue, Machine, MoveWorkspaceFileOptions, MoveWorkspaceFileResponse, MaintenanceTerminalCommandRun, TerminalCommandRunHandle, WriteWorkspaceFileOptions, WriteWorkspaceFileResponse, Workspace } from "../api";
import type { PluginCapability, PluginCapabilityProvision, WorkspaceTerminalCommandRunHandle } from "../../../shared/pluginApiTypes";
import type { AppState } from "../appState";
import type { BrowserPluginApiVersion } from "./browserPluginVersion";
import type { SettingsSection } from "../settingsRoute";
import type { LocalContributionId, PluginId, QualifiedContributionId } from "./ids";

export type { PluginCapability, PluginCapabilityProvision } from "../../../shared/pluginApiTypes";
export type { LocalContributionId, PluginId, QualifiedContributionId } from "./ids";
export type HtmlTemplateTag = (strings: TemplateStringsArray, ...values: unknown[]) => TemplateResult;
export type SvgTemplateTag = (strings: TemplateStringsArray, ...values: unknown[]) => TemplateResult;

export interface PiWebPluginRegistrationDeclaration {
  id: PluginId;
  machineId?: string;
  sourcePluginId?: PluginId;
  /** Host-attributed package discovery metadata. */
  manifestSource?: string;
  manifestScope?: string;
  machineSpecific?: boolean;
}

export interface PiWebPluginRegistration extends PiWebPluginRegistrationDeclaration {
  plugin: PiWebPlugin;
  backendRevision?: string;
  pairedRequestVersion?: 1;
  pairedChannelVersion?: 1;
  pairedResourceVersion?: 1;
}

export interface WorkspacePluginBinding {
  registrationPluginId: PluginId;
  sourcePluginId: PluginId;
  backendRevision?: string;
  pairedRequestVersion?: 1;
  pairedChannelVersion?: 1;
  pairedResourceVersion?: 1;
}

type MaybePromise<T> = T | Promise<T>;

export interface PiWebPlugin {
  apiVersion: BrowserPluginApiVersion;
  /** v6 only; checked before activation. */
  minApiMinor?: number;
  name: string;
  requires?: readonly PluginCapability[];
  activate(context: PluginActivationContext): MaybePromise<PluginActivationResult>;
}

export interface PluginActivationContext {
  readonly localization?: import("../../../plugin-api").PluginLocalization;
  readonly apiVersion: BrowserPluginApiVersion;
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
  readonly selection?: PluginSelectionService;
  /** Added for v6 entries only. */
  readonly state?: import("../../../plugin-api").PluginStateV6;
  readonly apiMinor?: number;
  readonly helpersFor?: import("../../../plugin-api").PluginHelpersFor;
}

export interface PluginCapabilityResolver {
  readonly resolve: <Value>(capability: PluginCapability<Value>) => Value;
}

export interface PluginStartContext {
  readonly capabilities: PluginCapabilityResolver;
  readonly signal: AbortSignal;
}

export interface PluginActivationResult {
  contributions: PluginContributions;
  provides?: readonly PluginCapabilityProvision[];
  start?(context: PluginStartContext): MaybePromise<void>;
  dispose?(signal: AbortSignal): MaybePromise<void>;
}

export type StylesheetContribution = import("../../../plugin-api").StylesheetContribution;

export interface QualifiedStylesheetContribution extends StylesheetContribution {
  id: QualifiedContributionId;
  pluginId: PluginId;
  machineId?: string;
  sourcePluginId?: PluginId;
}

export interface PluginContributions {
  stylesheets?: StylesheetContribution[];
  contentRenderers?: import("../../../plugin-api").ContentRendererContributionV5[];
  transcriptRenderers?: import("../../../plugin-api").TranscriptRendererContribution[];
  syntaxHighlighters?: import("../../../plugin-api").SyntaxHighlighterContribution[];
  markdownExtensions?: import("../../../plugin-api").MarkdownExtensionContribution[];
  filePreviewers?: import("../../../plugin-api").FilePreviewerContribution[];
  messageActions?: import("../../../plugin-api").MessageActionContribution[];
  actions?: PluginAction[];
  applicationPanels?: ApplicationPanelContribution[];
  /** v6 only. */
  sidebarPanels?: import("../../../plugin-api").SidebarPanelContributionV6[];
  workspacePanels?: WorkspacePanelContribution[];
  workspaceLabels?: WorkspaceLabelContribution[];
  sessionLabels?: SessionLabelContribution[];
  composerModelControls?: import("../../../plugin-api").ComposerModelControlContribution[];
  themes?: ThemeContribution[];
  fileIconThemes?: FileIconThemeContribution[];
  themePairs?: ThemePairContribution[];
}

export interface PluginMachine {
  id: string;
  name: string;
  kind: Machine["kind"];
}

/** The host serves workspace files through the published plugin contract. */
export type WorkspaceFileRequestOptions = PublicWorkspaceFileRequestOptions;

export interface WorkspaceFileReferenceOptions {
  readonly version?: string;
}

export interface WorkspaceFileUploadProgress {
  readonly loaded: number;
  readonly total: number;
  readonly percent: number;
  readonly lengthComputable: boolean;
}

export interface WorkspaceFileUploadOptions {
  readonly destinationFolder?: string;
  readonly createDirs?: boolean;
  readonly overwrite?: boolean;
  readonly onProgress?: (progress: WorkspaceFileUploadProgress) => void;
}

export interface WorkspaceFileUploadTask {
  readonly path: string;
  readonly completed: Promise<WriteWorkspaceFileResponse>;
  cancel(): void;
}

export interface WorkspaceFiles {
  readFile(path: string): Promise<FileContentResponse>;
  listFiles(path: string): Promise<FileTreeResponse>;
  writeFile(path: string, content: string | Uint8Array, options?: WriteWorkspaceFileOptions): Promise<WriteWorkspaceFileResponse>;
  deleteFile(path: string): Promise<DeleteWorkspaceFileResponse>;
  moveFile(fromPath: string, toPath: string, options?: MoveWorkspaceFileOptions): Promise<MoveWorkspaceFileResponse>;
}

export interface LegacyWorkspaceFiles extends WorkspaceFiles {
  readonly capabilityVersion?: undefined;
}

export interface WorkspaceFilesCapabilityV1 extends WorkspaceFiles {
  readonly capabilityVersion: 1;
  readonly defaultUploadFolder: string;
  readonly maxInlinePreviewBytes: number;
  readFile(path: string, options?: WorkspaceFileRequestOptions): Promise<FileContentResponse>;
  listFiles(path: string, options?: WorkspaceFileRequestOptions): Promise<FileTreeResponse>;
  deleteDirectory?(path: string, options?: DeleteWorkspaceDirectoryOptions): Promise<DeleteWorkspaceFileResponse>;
  moveDirectory?(fromPath: string, toPath: string): Promise<MoveWorkspaceDirectoryResponse>;
  previewUrl(path: string, options?: WorkspaceFileReferenceOptions): string;
  downloadUrl(path: string, options?: WorkspaceFileReferenceOptions): string;
  uploadFile(file: File, options?: WorkspaceFileUploadOptions): WorkspaceFileUploadTask;
}

export type WorkspaceFilesContextValue = LegacyWorkspaceFiles | WorkspaceFilesCapabilityV1;

export interface PluginPeerRequestOptions {
  readonly signal?: AbortSignal;
}

export interface PluginPeerChannelOptions {
  readonly signal?: AbortSignal;
  readonly onData: (data: JsonValue) => void;
}

export interface PluginPeerChannelClose {
  readonly code: number;
  readonly reason: string;
  readonly wasClean: boolean;
  readonly error?: Readonly<{ code: string; message: string }>;
}

export interface PluginPeerChannel {
  readonly closed: Promise<PluginPeerChannelClose>;
  send(data: JsonValue): void;
  close(reason?: string): void;
}

export type PluginPeer =
  | {
      request(operation: string, input: JsonValue, options?: PluginPeerRequestOptions): Promise<JsonValue>;
      resourceUrl?(operation: string, input: JsonValue): string;
      openChannel?(operation: string, input: JsonValue, options: PluginPeerChannelOptions): Promise<PluginPeerChannel>;
    }
  | {
      request?: undefined;
      openChannel(operation: string, input: JsonValue, options: PluginPeerChannelOptions): Promise<PluginPeerChannel>;
      resourceUrl?(operation: string, input: JsonValue): string;
    }
  | {
      request?: undefined;
      openChannel?: undefined;
      resourceUrl(operation: string, input: JsonValue): string;
    };

export interface WorkspaceHost {
  requestRender(): void;
}

export interface WorkspaceContext {
  catalog?: PluginCatalog;
  backend?: PluginBackend;
  machine: PluginMachine;
  workspace: Workspace;
  state: AppState;
  files: WorkspaceFilesContextValue;
  projects?: PluginProjects;
  peer?: PluginPeer;
  host: WorkspaceHost;
}

export interface WorkspaceTerminalCommandInput {
  title: string;
  command: string;
  metadata?: Record<string, string>;
  open?: boolean;
}

export interface WorkspacePanelTerminal {
  open(options?: { terminalId?: string | undefined }): void;
  runCommand(input: WorkspaceTerminalCommandInput): Promise<WorkspaceTerminalCommandRunHandle>;
}

export interface MaintenanceTerminal {
  open(options?: { terminalId?: string | undefined }): void;
  runCommand(input: WorkspaceTerminalCommandInput): Promise<TerminalCommandRunHandle<MaintenanceTerminalCommandRun>>;
}

export interface PiWebUnstableRuntimeContext {
  openSettings?: (section?: SettingsSection) => void;
  openMcpAuth?: (mode: "login" | "logout") => void | Promise<void>;
}

export type { PluginPromptEditor } from "../../../plugin-api";

export type { PluginNavigate, PluginNavigationPatchDestination, PluginNavigationOptions } from "../../../plugin-api";

export interface PluginRuntimeContext {
  /** Added by the v6 dispatcher only; never supplied to legacy callbacks. */
  helpers?: import("../../../plugin-api").PluginCallbackHelpers;
  lifecycle?: MachineLifecycle;
  catalog?: PluginCatalog;
  backend?: PluginBackend;
  navigate: PluginNavigate;
  state: AppState;
  projects?: PluginProjects;
  prompt: PluginPromptEditor;
  piWebUnstable?: PiWebUnstableRuntimeContext;
  openActionPalette: () => void;
  focusPrompt: () => void;
  addProject: () => void | Promise<void>;
  addMachine: () => void | Promise<void>;
  refreshSelectedMachine: () => void | Promise<void>;
  removeSelectedMachine: () => void | Promise<void>;
  openSelectedMachine: () => void | Promise<void>;
  configureAuth: () => void | Promise<void>;
  logoutAuth: () => void | Promise<void>;
  openThemePicker: () => void;
  openModelPicker: () => void | Promise<void>;
  openThinkingLevelPicker: () => void | Promise<void>;
  selectMainView: (view: AppState["mainView"]) => void;
  selectWorkspaceTool: (tool: QualifiedContributionId) => void;
  openTerminal: (options?: { terminalId?: string | undefined }) => void;
  /** @deprecated Compatibility alias that publishes `workspace.files` invalidation for the selected workspace. */
  refreshFiles: () => void | Promise<void>;
  /** Invalidate plugin workspace-panel data for the selected workspace. */
  refreshWorkspacePanels: (panelId?: QualifiedContributionId) => void | Promise<void>;
  refreshAppData: () => void | Promise<void>;
  refreshProjectWorkspaces?: () => void | Promise<void>;
  checkForPiWebUpdates?: () => void | Promise<void>;
  reloadPage: () => void;
  deleteWorkspace: (workspace?: Workspace) => void | Promise<void>;
  startSession: () => void | Promise<void>;
  archiveSession: () => void | Promise<void>;
  archiveSessionWithDescendants: () => void | Promise<void>;
  restoreSession: () => void | Promise<void>;
  reloadSession: () => void | Promise<void>;
  deleteCachedNewSession: () => void | Promise<void>;
  stopActiveWork: () => void | Promise<void>;
}

export interface PluginAction {
  id: LocalContributionId;
  title: string;
  description?: string;
  shortcut?: string;
  /** Former qualified action ids whose saved shortcut preference should still apply. */
  shortcutAliases?: QualifiedContributionId[];
  group?: string;
  placement?: "workspace-create";
  enabled?: (context: PluginRuntimeContext) => boolean;
  /** Explain why a disabled action is visible but unavailable. */
  disabledReason?: (context: PluginRuntimeContext) => string | undefined;
  run: (context: PluginRuntimeContext) => void | Promise<void>;
}

export interface QualifiedPluginAction extends AppAction {
  pluginId: PluginId;
  localId: LocalContributionId;
  machineId?: string;
}

export type ContributionQueryValue = string | number | boolean | readonly (string | number | boolean)[];

export interface WorkspacePanelNavigationV1 {
  readonly version: 1;
  readonly contributionId: QualifiedContributionId;
  readonly query: Readonly<Record<string, string | readonly string[]>>;
  set(key: string, value: ContributionQueryValue | undefined | null, options?: { replace?: boolean | undefined }): void;
  patch?(values: Readonly<Record<string, ContributionQueryValue | undefined | null>>, options?: { replace?: boolean | undefined }): void;
}

export interface WorkspacePanelContext extends WorkspaceContext {
  navigate: PluginNavigate;
  prompt: PluginPromptEditor;
  terminal: WorkspacePanelTerminal;
  /** Contribution-scoped address-bar state for deep links and browser history. */
  navigation?: WorkspacePanelNavigationV1;
}

export interface ApplicationPanelContext {
  lifecycle?: MachineLifecycle;
  catalog?: PluginCatalog;
  backend?: PluginBackend;
  machine: PluginMachine;
  state: AppState;
  projects?: PluginProjects;
  workspace?: Workspace;
  terminal?: WorkspacePanelTerminal;
  /** Runs on this machine in PI WEB's maintenance directory, independent of workspace selection. */
  maintenanceTerminal?: MaintenanceTerminal;
  /** Contribution-scoped query state for the application panel. */
  navigation?: WorkspacePanelNavigationV1;
  navigate: PluginNavigate;
  prompt: PluginPromptEditor;
  host: WorkspaceHost;
}

export interface ApplicationPanelContribution {
  id: LocalContributionId;
  title: string;
  icon?: TemplateResult;
  order?: number;
  visible?: (context: ApplicationPanelContext) => boolean;
  badge?: (context: ApplicationPanelContext) => string | number | TemplateResult | undefined;
  onInvalidate?: (context: ApplicationPanelContext) => void | Promise<void>;
  render: (context: ApplicationPanelContext, mountSignal?: AbortSignal) => TemplateResult;
}

export interface QualifiedApplicationPanelContribution extends ApplicationPanelContribution {
  id: QualifiedContributionId;
  /** Host-generated portable identity; never an author-defined migration alias. */
  sourceContributionId: QualifiedContributionId;
  pluginId: PluginId;
  localId: LocalContributionId;
  machineId?: string;
  sourcePluginId?: PluginId;
}

export type WorkspacePanelIcon = TemplateResult;
export type WorkspaceResource = "workspace.files";
export type WorkspaceInvalidationReason = "manual" | "mutation" | "agent-activity";

export interface WorkspaceInvalidation {
  readonly reason: WorkspaceInvalidationReason;
  readonly resources: readonly WorkspaceResource[];
}

export interface WorkspacePanelContribution {
  id: LocalContributionId;
  title: string;
  icon?: WorkspacePanelIcon;
  order?: number;
  visible?: (context: WorkspacePanelContext) => boolean;
  /** Return a deep-link query to open a workspace-relative file, or undefined if unsupported. */
  fileOpenQuery?: (context: WorkspacePanelContext, path: string) => Readonly<Record<string, ContributionQueryValue>> | undefined;
  badge?: (context: WorkspacePanelContext) => string | number | TemplateResult | undefined;
  invalidationResources?: readonly WorkspaceResource[];
  onInvalidate?: (context: WorkspacePanelContext, invalidation?: WorkspaceInvalidation) => void | Promise<void>;
  render: (context: WorkspacePanelContext, mountSignal?: AbortSignal) => TemplateResult;
}

export interface QualifiedWorkspacePanelContribution extends WorkspacePanelContribution {
  id: QualifiedContributionId;
  /** Host-generated portable identity; never an author-defined migration alias. */
  sourceContributionId: QualifiedContributionId;
  pluginId: PluginId;
  localId: LocalContributionId;
  machineId?: string;
  sourcePluginId?: PluginId;
}

export interface WorkspaceLabelContext extends WorkspaceContext {
  machine: PluginMachine;
  workspace: Workspace;
  state: AppState;
  files: WorkspaceFilesContextValue;
  host: WorkspaceHost;
}

export type WorkspaceLabelItem = WorkspaceLabelTextItem | WorkspaceLabelLinkItem | WorkspaceLabelRenderItem;

export interface WorkspaceLabelTextItem {
  type: "text";
  text: string;
  title?: string;
}

export interface WorkspaceLabelLinkItem {
  type: "link";
  text: string;
  href: string;
  title?: string;
  target?: "_blank" | "_self";
}

export interface WorkspaceLabelRenderItem {
  type: "render";
  render: () => TemplateResult;
}

export interface WorkspaceLabelContribution {
  id: LocalContributionId;
  order?: number;
  visible?: (context: WorkspaceLabelContext) => boolean;
  items: (context: WorkspaceLabelContext) => WorkspaceLabelItem[];
}

export interface SessionLabelContext extends WorkspaceContext {
  session: Readonly<PluginSelectedSession>;
  navigate: PluginNavigate;
}

export type { SessionLabelItem } from "../../../plugin-api";

export interface SessionLabelContribution {
  id: LocalContributionId;
  order?: number;
  visible?: (context: SessionLabelContext) => boolean;
  items: (context: SessionLabelContext) => import("../../../plugin-api").SessionLabelItem[];
}

export interface QualifiedSessionLabelContribution extends SessionLabelContribution {
  id: QualifiedContributionId;
  pluginId: PluginId;
  localId: LocalContributionId;
  machineId?: string;
  sourcePluginId?: string;
}

export type { FileIconAsset, FileIconThemeContribution } from "../../../plugin-api";

export interface QualifiedFileIconThemeContribution extends FileIconThemeContribution {
  id: QualifiedContributionId;
  pluginId: PluginId;
  localId: LocalContributionId;
}

export type ThemeColorScheme = "dark" | "light";

export interface ThemeContribution {
  id: LocalContributionId;
  name: string;
  description?: string;
  order?: number;
  colorScheme: ThemeColorScheme;
  stylesheets?: StylesheetContribution[];
  /** Compatibility-only palettes from v4 plugins. */
  tokens?: import("../../../plugin-api").ThemeTokens;
}

export interface ThemePairContribution {
  id: LocalContributionId;
  name: string;
  description?: string;
  order?: number;
  light: LocalContributionId;
  dark: LocalContributionId;
}

export interface QualifiedThemeContribution extends ThemeContribution {
  id: QualifiedContributionId;
  pluginId: PluginId;
  localId: LocalContributionId;
}

export interface QualifiedThemePairContribution extends Omit<ThemePairContribution, "id" | "light" | "dark"> {
  id: QualifiedContributionId;
  pluginId: PluginId;
  localId: LocalContributionId;
  light: QualifiedContributionId;
  dark: QualifiedContributionId;
}

export interface QualifiedWorkspaceLabelContribution extends WorkspaceLabelContribution {
  id: QualifiedContributionId;
  pluginId: PluginId;
  localId: LocalContributionId;
  machineId?: string;
  sourcePluginId?: string;
}

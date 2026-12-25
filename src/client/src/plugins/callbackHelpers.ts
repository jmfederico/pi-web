import type {
  MachineLifecycle, MaintenanceTerminal, PluginBrowserControls, PluginCallbackHelpers, PluginCallbackTarget, PluginCatalogChange, PluginConversationCallbackHelpers,
  PluginConversationTarget, PluginHelpersFor, PluginMachineCallbackHelpers, PluginMachineHelpers, PluginMachineTarget, PluginNavigationOptions,
  PluginNavigationOrder, PluginNavigationOrderScope, PluginNavigationPatchDestination, PluginProjectsV6, PluginPromptEditorV6, PluginSelectionControls, PluginSessionAttention, PluginSessionSnapshot, PluginSessionsV6, PluginWorkspaceCallbackHelpers,
  PluginWorkspaceFilesV6, PluginWorkspaceTarget, WorkspacePanelTerminal,
} from "../../../plugin-api";
import type { Workspace } from "../api";
import type { NavigationOrderScope } from "../controllers/navigationOrderController";
import { projectsApi } from "../api/clients";
import { createPluginCatalog } from "./catalog";
import { helperError } from "./helperError";
import { createPluginBackend } from "./pluginPeer";
import { createPluginProjects } from "./projects";
import { createPluginSessionLifecycle } from "./sessionLifecycle";
import type { WorkspacePluginBinding } from "./types";

/** Host commands may finish synchronously; plugins always get a promise. */
type HostCommands<Commands> = {
  [Name in keyof Commands]: Commands[Name] extends (...args: infer Args) => Promise<void> ? (...args: Args) => void | Promise<void> : never;
};
type TargetDepth = keyof PluginCallbackTarget;
const targetDepths = ["machineId", "projectId", "workspaceId", "sessionId"] as const satisfies readonly TargetDepth[];

/** App-owned facilities supplied without giving the registry access to shell state. */
export interface BrowserCallbackHost {
  /** The signal cancels a direct restart that has not launched yet. */
  machineLifecycle(machineId: string, signal: AbortSignal): MachineLifecycle;
  workspaceFiles(target: PluginWorkspaceTarget, signal: AbortSignal, workspace?: Workspace): PluginWorkspaceFilesV6 | undefined;
  /** Find a registered workspace, or reject. */
  resolveWorkspace(target: PluginWorkspaceTarget, signal: AbortSignal): Promise<Workspace>;
  prompt(target: PluginConversationTarget, pluginId: string, signal: AbortSignal): PluginPromptEditorV6 | undefined;
  terminal(target: PluginWorkspaceTarget, pluginId: string, signal: AbortSignal, workspace?: Workspace): WorkspacePanelTerminal | undefined;
  maintenanceTerminal(machineId: string, pluginId: string, signal: AbortSignal): MaintenanceTerminal | undefined;
  navigate(target: PluginCallbackTarget, destination: PluginNavigationPatchDestination, options?: PluginNavigationOptions): Promise<void>;
  requestRender(): void;
  sessionAttention(machineId: string, session: PluginSessionSnapshot): PluginSessionAttention;
  navigationOrder: {
    load(scope: NavigationOrderScope): Promise<void>;
    loadedIds(scope: NavigationOrderScope): readonly string[] | undefined;
  };
  /** Returns an idempotent unsubscribe function. */
  onCatalogChange(machineId: string, listener: (change: PluginCatalogChange) => void): () => void;
  browser: HostCommands<PluginBrowserControls>;
  selection: HostCommands<PluginSelectionControls>;
  /** What the browser shows now, for comparison with a captured target. */
  currentTarget(): PluginCallbackTarget;
}

export type CallbackHelpersFactory = (target: PluginCallbackTarget, signal?: AbortSignal, workspace?: Workspace, metadataOnly?: boolean) => PluginCallbackHelpers;

function requireHost(host: BrowserCallbackHost | undefined): BrowserCallbackHost {
  if (host === undefined) throw helperError("unavailable", "Browser callback operations are not available in this host");
  return host;
}

/** Compare only the IDs an operation needs: a deeper selection change does not affect it. */
export function requireSelected(host: BrowserCallbackHost | undefined, target: PluginCallbackTarget, depth: TargetDepth): BrowserCallbackHost {
  if (target[depth] === undefined) throw helperError("unavailable", `This callback's target has no ${depth}`);
  const available = requireHost(host);
  const current = available.currentTarget();
  if (targetDepths.slice(0, targetDepths.indexOf(depth) + 1).some((id) => target[id] !== current[id])) {
    throw helperError("not-selected", "This plugin callback's target is no longer selected");
  }
  return available;
}

function createBrowserControls(host: BrowserCallbackHost | undefined, signal: AbortSignal): PluginBrowserControls {
  const controls = () => { signal.throwIfAborted(); return requireHost(host).browser; };
  return Object.freeze<PluginBrowserControls>({
    openActionPalette: async () => { await controls().openActionPalette(); },
    openSettings: async () => { await controls().openSettings(); },
    openThemePicker: async () => { await controls().openThemePicker(); },
    configureAuth: async () => { await controls().configureAuth(); },
    logoutAuth: async () => { await controls().logoutAuth(); },
    addMachine: async () => { await controls().addMachine(); },
    addProject: async () => { await controls().addProject(); },
    selectMainView: async (view) => { await controls().selectMainView(view); },
    refreshAppData: async () => { await controls().refreshAppData(); },
    reloadPage: async () => { await controls().reloadPage(); },
  });
}

function createSelectionControls(host: BrowserCallbackHost | undefined, target: PluginCallbackTarget, signal: AbortSignal): PluginSelectionControls {
  const controls = (depth: TargetDepth) => {
    signal.throwIfAborted();
    return requireSelected(host, target, depth).selection;
  };
  return Object.freeze<PluginSelectionControls>({
    checkForPiWebUpdates: async () => { await controls("machineId").checkForPiWebUpdates(); },
    refreshProjectWorkspaces: async () => { await controls("projectId").refreshProjectWorkspaces(); },
    selectWorkspaceTool: async (tool) => { await controls("workspaceId").selectWorkspaceTool(tool); },
    refreshWorkspacePanels: async (panelId) => { await controls("workspaceId").refreshWorkspacePanels(panelId); },
    startSession: async () => { await controls("workspaceId").startSession(); },
    focusPrompt: async () => { await controls("sessionId").focusPrompt(); },
    openModelPicker: async () => { await controls("sessionId").openModelPicker(); },
    openThinkingLevelPicker: async () => { await controls("sessionId").openThinkingLevelPicker(); },
    reloadSession: async () => { await controls("sessionId").reloadSession(); },
    archiveSession: async () => { await controls("sessionId").archiveSession(); },
    stopActiveWork: async () => { await controls("sessionId").stopActiveWork(); },
  });
}

/** Copy untyped plugin input once, rejecting partial identities before any lookup. */
function snapshotTarget(value: PluginCallbackTarget): PluginCallbackTarget {
  const target: Partial<Record<TargetDepth, string>> = {};
  let missing: TargetDepth | undefined;
  for (const id of targetDepths) {
    const part: unknown = value[id];
    if (part === undefined) { missing ??= id; continue; }
    if (typeof part !== "string" || part === "") throw new TypeError(`Helper target ${id} must be a non-empty string`);
    if (missing !== undefined) throw new TypeError(`Helper target ${id} requires ${missing}`);
    target[id] = part;
  }
  return Object.freeze(target);
}

function navigationOrderScope(machineId: string, scope: PluginNavigationOrderScope): NavigationOrderScope {
  const id = (value: unknown, name: string): string => {
    if (typeof value !== "string" || value === "") throw new TypeError(`Navigation order ${name} must be a non-empty string`);
    return value;
  };
  switch (scope.kind) {
    case "projects": return { kind: "projects", machineId };
    case "workspaces": return { kind: "workspaces", machineId, projectId: id(scope.projectId, "projectId") };
    case "session-pins": return { kind: "sessionPins", machineId, projectId: id(scope.projectId, "projectId"), workspaceId: id(scope.workspaceId, "workspaceId") };
    default: throw new TypeError("Unknown navigation order scope");
  }
}

export function createHelpersFor(
  host: BrowserCallbackHost | undefined,
  /** Without a machine, whether the plugin is running at all. */
  canContribute: (machineId: string | undefined) => boolean,
  signal: AbortSignal,
  factory: CallbackHelpersFactory,
): PluginHelpersFor {
  const requireDestination = (machineId: string | undefined) => {
    signal.throwIfAborted();
    if (!canContribute(machineId)) throw helperError("unavailable", machineId === undefined ? "This plugin has not started" : "This plugin is unavailable on the requested machine");
  };
  function helpersFor(target: PluginConversationTarget): Promise<PluginConversationCallbackHelpers>;
  function helpersFor(target: PluginWorkspaceTarget): Promise<PluginWorkspaceCallbackHelpers>;
  function helpersFor(target: PluginMachineTarget): Promise<PluginMachineCallbackHelpers>;
  function helpersFor(target: PluginCallbackTarget): Promise<PluginCallbackHelpers>;
  async function helpersFor(value: PluginCallbackTarget): Promise<PluginCallbackHelpers> {
    signal.throwIfAborted();
    const target = snapshotTarget(value);
    const { machineId, projectId, workspaceId } = target;
    requireDestination(machineId);
    if (machineId === undefined || projectId === undefined || workspaceId === undefined) return factory(target, signal);
    const workspace = await requireHost(host).resolveWorkspace({ machineId, projectId, workspaceId }, signal);
    // Machine eligibility can change while the lookup is in flight.
    requireDestination(machineId);
    const helpers = factory(target, signal, workspace);
    if (helpers.files === undefined) throw helperError("unavailable", "The requested workspace is unavailable");
    return helpers;
  }
  return helpersFor;
}

function createMachineHelpers(
  host: BrowserCallbackHost | undefined, binding: WorkspacePluginBinding, ownerMachineId: string | undefined,
  machineId: string, signal: AbortSignal, canContribute: (machineId: string) => boolean,
): PluginMachineHelpers {
  const { suggestDirectories, getWorktreeFolder } = createPluginProjects(projectsApi, machineId, signal);
  const { get, pin, unpin, archive, restore, delete: remove, abort, close } = createPluginSessionLifecycle(machineId, signal, undefined, (id) => {
    if (!canContribute(id)) throw helperError("unavailable", "This plugin is unavailable on the requested machine");
  });
  const backend = ownerMachineId === machineId ? createPluginBackend(binding, machineId, signal, true) : undefined;
  const maintenanceTerminal = host?.maintenanceTerminal(machineId, binding.registrationPluginId, signal);
  const available = () => { signal.throwIfAborted(); return requireHost(host); };
  return Object.freeze<PluginMachineHelpers>({
    catalog: createPluginCatalog(machineId, signal),
    onCatalogChange(listener) {
      const unsubscribe = available().onCatalogChange(machineId, listener);
      const release = () => { signal.removeEventListener("abort", release); unsubscribe(); };
      signal.addEventListener("abort", release, { once: true });
      return release;
    },
    projects: Object.freeze<PluginProjectsV6>({ machineId, suggestDirectories, getWorktreeFolder }),
    sessions: Object.freeze<PluginSessionsV6>({
      machineId, get, pin, unpin, archive, restore, delete: remove, abort, close,
      attention: (session) => available().sessionAttention(machineId, session),
    }),
    order: Object.freeze<PluginNavigationOrder>({
      load: async (scope) => { await available().navigationOrder.load(navigationOrderScope(machineId, scope)); },
      ids: (scope) => available().navigationOrder.loadedIds(navigationOrderScope(machineId, scope)),
    }),
    lifecycle: Object.freeze<MachineLifecycle>({
      async requestRestart(options) {
        signal.throwIfAborted();
        return requireHost(host).machineLifecycle(machineId, signal).requestRestart(options);
      },
    }),
    ...(backend === undefined ? {} : { backend }),
    ...(maintenanceTerminal === undefined ? {} : { maintenanceTerminal }),
  });
}

export function createCallbackHelpers(
  host: BrowserCallbackHost | undefined,
  binding: WorkspacePluginBinding,
  ownerMachineId: string | undefined,
  target: PluginCallbackTarget,
  signal: AbortSignal,
  canContribute: (machineId: string) => boolean,
  verifiedWorkspace?: Workspace,
  metadataOnly = false,
): PluginCallbackHelpers {
  const { machineId, projectId, workspaceId, sessionId } = target;
  const workspace = metadataOnly || machineId === undefined || projectId === undefined || workspaceId === undefined
    ? undefined : { machineId, projectId, workspaceId };
  const pluginId = binding.registrationPluginId;
  const files = workspace === undefined ? undefined : host?.workspaceFiles(workspace, signal, verifiedWorkspace);
  const terminal = workspace === undefined ? undefined : host?.terminal(workspace, pluginId, signal, verifiedWorkspace);
  const prompt = workspace === undefined || sessionId === undefined ? undefined : host?.prompt({ ...workspace, sessionId }, pluginId, signal);
  const capturedTarget = Object.freeze({ ...target });
  return Object.freeze<PluginCallbackHelpers>({
    target: capturedTarget,
    signal,
    browser: createBrowserControls(host, signal),
    selection: createSelectionControls(host, capturedTarget, signal),
    async navigate(destination: PluginNavigationPatchDestination, options?: PluginNavigationOptions) {
      signal.throwIfAborted();
      return requireHost(host).navigate(capturedTarget, destination, options);
    },
    requestRender() {
      signal.throwIfAborted();
      requireHost(host).requestRender();
    },
    for: createHelpersFor(host, (id) => id === undefined || canContribute(id), signal, (nextTarget, _signal, nextWorkspace) =>
      createCallbackHelpers(host, binding, ownerMachineId, nextTarget, signal, canContribute, nextWorkspace)),
    ...(machineId === undefined ? {} : { machine: createMachineHelpers(host, binding, ownerMachineId, machineId, signal, canContribute) }),
    ...(files === undefined ? {} : { files }),
    ...(terminal === undefined ? {} : { terminal }),
    ...(prompt === undefined ? {} : { prompt }),
  });
}

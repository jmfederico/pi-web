import type {
  MachineLifecycle, MaintenanceTerminal, PluginBrowserControls, PluginBrowserSessionCommand, PluginBrowserSessions, PluginCallbackHelpers, PluginCallbackTarget, PluginCatalogChange, PluginConversationCallbackHelpers,
  PluginConversationTarget, PluginHelpersFor, PluginHistoryResultV6, PluginMachineCallbackHelpers, PluginMachineHelpers, PluginMachineTarget,
  PluginNavigationOptions, PluginNavigationPatchDestination, PluginNavigationRowLabels,
  PluginNavigationRows, PluginNavigationRowTarget, PluginOperationOptionsV6,
  PluginProjectsV6, PluginPromptEditorV6, PluginSelectionControls, PluginSessionAttention, PluginSessionsV6, PluginSessionSnapshot,
  PluginStateV6, PluginTranscriptCallbackHelpers, PluginTranscriptTarget, PluginWorkspaceCallbackHelpers,
  PluginWorkspaceFilesV6, PluginWorkspaceSelection, PluginWorkspaceTarget, WorkspacePanelTerminal,
} from "../../../plugin-api";
import type { Workspace } from "../api";
import { projectsApi } from "../api/clients";
import { snapshotTarget, targetDepths } from "./callbackTarget";
import type { PluginObservations } from "./selection";
import { createPluginCatalog } from "./catalog";
import { helperError } from "./helperError";
import { createPluginNavigationOrder, type PluginNavigationOrderHost } from "./navigationOrder";
import { createPluginBackend } from "./pluginPeer";
import { createPluginProjects } from "./projects";
import { createPluginSessionLifecycle } from "./sessionLifecycle";
import type { WorkspacePluginBinding } from "./types";

/** Host commands may finish synchronously; plugins always get a promise. */
type HostCommands<Commands> = {
  [Name in keyof Commands]: Commands[Name] extends (...args: infer Args) => Promise<void> ? (...args: Args) => void | Promise<void> : never;
};
/** Loads before opening, so the caller can be gone by then. */
type OpenAfterLoading = (signal: AbortSignal) => void | Promise<void>;
type TargetDepth = keyof PluginCallbackTarget;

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
  browserSessions(machineId: string, pluginId: string, signal: AbortSignal): Omit<PluginBrowserSessions, "run">;
  runBrowserSessionCommand(command: PluginBrowserSessionCommand): void | Promise<void>;
  navigationRows: {
    getSnapshot(): ReturnType<PluginNavigationRows["getSnapshot"]>;
    attention: NonNullable<PluginNavigationRows["attention"]>;
    currentLabels(target: Parameters<PluginNavigationRows["currentLabels"]>[0]): ReturnType<PluginNavigationRows["currentLabels"]>;
    workspaceCreation(projectId: string): ReturnType<PluginNavigationRows["workspaceCreation"]>;
    createWorkspace(projectId: string, actionId: string): void | Promise<void>;
    openProject(projectId: string): void | Promise<void>;
    openWorkspace(target: PluginWorkspaceTarget): void | Promise<void>;
    startSession(target: PluginWorkspaceTarget, signal: AbortSignal): Promise<void>;
    openActions(machineId: string, target: PluginNavigationRowTarget, anchor: HTMLButtonElement, useHostOrder: boolean, signal: AbortSignal): void;
    resolveLabels(target: PluginWorkspaceTarget, signal: AbortSignal): Promise<PluginNavigationRowLabels>;
  };
  navigationOrder: PluginNavigationOrderHost;
  /** Returns an idempotent unsubscribe function. */
  onCatalogChange(machineId: string, listener: (change: PluginCatalogChange) => void): () => void;
  browser: HostCommands<Omit<PluginBrowserControls, "logoutAuth">> & { logoutAuth: OpenAfterLoading };
  selection: HostCommands<Omit<PluginSelectionControls, "fork" | "goBack" | "openModelPicker" | "openThinkingLevelPicker">>
    & { openModelPicker: OpenAfterLoading; openThinkingLevelPicker: OpenAfterLoading };
  history(pluginId: string, entryId: string, action: "fork" | "back", signal: AbortSignal): Promise<PluginHistoryResultV6>;
  /** What the browser shows now, for comparison with a captured target. */
  currentTarget(): PluginCallbackTarget;
}

export type CallbackHelpersFactory = (target: PluginCallbackTarget, signal?: AbortSignal, workspace?: Workspace, metadataOnly?: boolean, panelMount?: AbortSignal) => PluginCallbackHelpers;

function requireHost(host: BrowserCallbackHost | undefined): BrowserCallbackHost {
  if (host === undefined) throw helperError("unavailable", "Browser callback operations are not available in this host");
  return host;
}

/** Compare only the IDs an operation needs: a deeper selection change does not affect it. */
export function requireSelected(host: BrowserCallbackHost | undefined, target: PluginCallbackTarget, depth: TargetDepth): BrowserCallbackHost {
  if (target[depth] === undefined) throw helperError("unavailable", `This callback's target has no ${depth}`);
  const available = requireHost(host);
  const current = available.currentTarget();
  if (targetDepths.slice(0, targetDepths.indexOf(depth) + 1).some((id) => target[id] !== undefined && target[id] !== current[id])) {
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
    openSessionCleanup: async () => { await controls().openSessionCleanup(); },
    configureAuth: async () => { await controls().configureAuth(); },
    logoutAuth: async () => { await controls().logoutAuth(signal); },
    addMachine: async () => { await controls().addMachine(); },
    addProject: async () => { await controls().addProject(); },
    selectMainView: async (view) => { await controls().selectMainView(view); },
    refreshAppData: async () => { await controls().refreshAppData(); },
    reloadPage: async () => { await controls().reloadPage(); },
  });
}

function createSelectionControls(host: BrowserCallbackHost | undefined, target: PluginCallbackTarget, signal: AbortSignal, pluginId: string): PluginSelectionControls {
  const controls = (depth: TargetDepth) => {
    signal.throwIfAborted();
    return requireSelected(host, target, depth).selection;
  };
  const history = async (entryId: string, action: "fork" | "back") => {
    signal.throwIfAborted();
    if (typeof entryId !== "string" || entryId === "") throw new TypeError("Expected an entry ID");
    return requireSelected(host, target, "sessionId").history(pluginId, entryId, action, signal);
  };
  return Object.freeze<PluginSelectionControls>({
    fork: (entryId) => history(entryId, "fork"),
    goBack: (entryId) => history(entryId, "back"),
    checkForPiWebUpdates: async () => { await controls("machineId").checkForPiWebUpdates(); },
    refreshProjectWorkspaces: async () => { await controls("projectId").refreshProjectWorkspaces(); },
    selectWorkspaceTool: async (tool) => { await controls("workspaceId").selectWorkspaceTool(tool); },
    refreshWorkspacePanels: async (panelId) => { await controls("workspaceId").refreshWorkspacePanels(panelId); },
    startSession: async () => { await controls("workspaceId").startSession(); },
    focusPrompt: async () => { await controls("sessionId").focusPrompt(); },
    openModelPicker: async () => { await controls("sessionId").openModelPicker(signal); },
    openThinkingLevelPicker: async () => { await controls("sessionId").openThinkingLevelPicker(signal); },
    reloadSession: async () => { await controls("sessionId").reloadSession(); },
    archiveSession: async () => { await controls("sessionId").archiveSession(); },
    stopActiveWork: async () => { await controls("sessionId").stopActiveWork(); },
  });
}

export function createHelpersFor(
  host: BrowserCallbackHost | undefined,
  /** Without a machine, whether the plugin is running at all. */
  canContribute: (machineId: string | undefined) => boolean,
  signal: AbortSignal,
  factory: CallbackHelpersFactory,
): PluginHelpersFor {
  function helpersFor(target: PluginConversationTarget, options?: PluginOperationOptionsV6): Promise<PluginConversationCallbackHelpers>;
  function helpersFor(target: PluginWorkspaceTarget, options?: PluginOperationOptionsV6): Promise<PluginWorkspaceCallbackHelpers>;
  function helpersFor(target: PluginTranscriptTarget, options?: PluginOperationOptionsV6): Promise<PluginTranscriptCallbackHelpers>;
  function helpersFor(target: PluginMachineTarget, options?: PluginOperationOptionsV6): Promise<PluginMachineCallbackHelpers>;
  function helpersFor(target: PluginCallbackTarget, options?: PluginOperationOptionsV6): Promise<PluginCallbackHelpers>;
  async function helpersFor(value: PluginCallbackTarget, options?: PluginOperationOptionsV6): Promise<PluginCallbackHelpers> {
    const operation = options?.signal === undefined ? signal : AbortSignal.any([signal, options.signal]);
    const requireDestination = (machineId: string | undefined) => {
      operation.throwIfAborted();
      if (!canContribute(machineId)) throw helperError("unavailable", machineId === undefined ? "This plugin has not started" : "This plugin is unavailable on the requested machine");
    };
    operation.throwIfAborted();
    const target = snapshotTarget(value);
    const { machineId, projectId, workspaceId } = target;
    requireDestination(machineId);
    if (machineId === undefined || projectId === undefined || workspaceId === undefined) return factory(target, operation);
    const workspace = await requireHost(host).resolveWorkspace({ machineId, projectId, workspaceId }, operation);
    // Machine eligibility can change while the lookup is in flight.
    requireDestination(machineId);
    const helpers = factory(target, operation, workspace);
    if (helpers.files === undefined) throw helperError("unavailable", "The requested workspace is unavailable");
    return helpers;
  }
  return helpersFor;
}

function createMachineHelpers(
  host: BrowserCallbackHost | undefined, binding: WorkspacePluginBinding, ownerMachineId: string | undefined,
  machineId: string, signal: AbortSignal, canContribute: (machineId: string) => boolean,
): PluginMachineHelpers {
  const catalog = createPluginCatalog(machineId, signal);
  const { suggestDirectories, getWorktreeFolder } = createPluginProjects(projectsApi, machineId, signal);
  const requireEligible = (id: string) => {
    if (!canContribute(id)) throw helperError("unavailable", "This plugin is unavailable on the requested machine");
  };
  const { get, pin, unpin, archive, restore, delete: remove, abort, close } = createPluginSessionLifecycle(machineId, signal, undefined, requireEligible);
  const backend = ownerMachineId === machineId ? createPluginBackend(binding, machineId, signal, true) : undefined;
  const maintenanceTerminal = host?.maintenanceTerminal(machineId, binding.registrationPluginId, signal);
  const available = () => { signal.throwIfAborted(); return requireHost(host); };
  const operationSignal = (options?: PluginOperationOptionsV6) => options?.signal === undefined ? signal : AbortSignal.any([signal, options.signal]);
  const selectedHost = (operation: AbortSignal) => {
    operation.throwIfAborted();
    const selected = requireSelected(host, { machineId }, "machineId");
    requireEligible(machineId);
    return selected;
  };
  const browserSessions = () => {
    const host = available();
    requireEligible(machineId);
    return host.browserSessions(machineId, binding.registrationPluginId, signal);
  };
  const workspaceTarget = ({ projectId, workspaceId }: PluginWorkspaceSelection): PluginWorkspaceTarget => {
    if (typeof projectId !== "string" || projectId === "" || typeof workspaceId !== "string" || workspaceId === "") {
      throw new TypeError("Expected a project ID and workspace ID");
    }
    return { machineId, projectId, workspaceId };
  };
  return Object.freeze<PluginMachineHelpers>({
    catalog,
    onCatalogChange(listener, options) {
      const operation = operationSignal(options);
      operation.throwIfAborted();
      const unsubscribe = available().onCatalogChange(machineId, listener);
      const release = () => { operation.removeEventListener("abort", release); unsubscribe(); };
      operation.addEventListener("abort", release, { once: true });
      return release;
    },
    projects: Object.freeze<PluginProjectsV6>({ machineId, suggestDirectories, getWorktreeFolder }),
    sessions: Object.freeze<PluginSessionsV6>({
      machineId, get, pin, unpin, archive, restore, delete: remove, abort, close,
      browser: Object.freeze<PluginBrowserSessions>({
        async run(workspace, command, options) {
          const operation = operationSignal(options);
          const target = workspaceTarget(workspace);
          const selected = selectedHost(operation);
          requireSelected(selected, target, "workspaceId");
          await selected.runBrowserSessionCommand(command);
        },
        getSnapshot: () => browserSessions().getSnapshot(),
        subscribe: (listener, options) => browserSessions().subscribe((snapshot) =>
          snapshot === undefined || canContribute(machineId) ? listener(snapshot) : undefined, options),
      }),
      attention: (session) => available().sessionAttention(machineId, session),
    }),
    order: createPluginNavigationOrder(machineId, signal, catalog, () => requireHost(host).navigationOrder,
      () => { requireEligible(machineId); }, () => browserSessions().getSnapshot()),
    navigationRows: Object.freeze<PluginNavigationRows>({
      getSnapshot() {
        return selectedHost(signal).navigationRows.getSnapshot();
      },
      attention(target) {
        return selectedHost(signal).navigationRows.attention(target);
      },
      currentLabels(target) {
        const { navigationRows } = selectedHost(signal);
        const { projectId, workspaceId } = workspaceTarget(target);
        switch (target.kind) {
          case "workspace": return navigationRows.currentLabels({ kind: "workspace", projectId, workspaceId });
          case "session":
            if (typeof target.sessionId !== "string" || target.sessionId === "") throw new TypeError("Expected a session ID");
            return navigationRows.currentLabels({ kind: "session", projectId, workspaceId, sessionId: target.sessionId });
          default: throw new TypeError("Expected a workspace or session row");
        }
      },
      workspaceCreation(projectId) {
        return selectedHost(signal).navigationRows.workspaceCreation(projectId);
      },
      async createWorkspace(projectId, actionId, options) {
        await selectedHost(operationSignal(options)).navigationRows.createWorkspace(projectId, actionId);
      },
      async open(target, options) {
        const selected = selectedHost(operationSignal(options));
        switch (target.kind) {
          case "workspace": await selected.navigationRows.openWorkspace(workspaceTarget(target)); break;
          case "project":
            if (typeof target.projectId !== "string" || target.projectId === "") throw new TypeError("Expected a project ID");
            await selected.navigationRows.openProject(target.projectId);
            break;
          default: throw new TypeError("Expected a project or workspace row");
        }
      },
      async startSession(target, options) {
        const operation = operationSignal(options);
        await selectedHost(operation).navigationRows.startSession(workspaceTarget(target), operation);
      },
      openActions(target, anchor, options) {
        const operation = operationSignal(options);
        const host = selectedHost(operation);
        const { kind, projectId } = target;
        let row: PluginNavigationRowTarget;
        switch (kind) {
          case "project":
            if (typeof projectId !== "string" || projectId === "") throw new TypeError("Expected a project ID");
            row = { kind, projectId };
            break;
          case "workspace":
            row = { kind, projectId, workspaceId: workspaceTarget(target).workspaceId };
            break;
          case "session": {
            const { sessionId } = target;
            if (typeof sessionId !== "string" || sessionId === "") throw new TypeError("Expected a session ID");
            row = { kind, projectId, workspaceId: workspaceTarget(target).workspaceId, sessionId };
            break;
          }
          default: throw new TypeError("Unknown navigation row kind");
        }
        host.navigationRows.openActions(machineId, row, anchor, options?.order === "host", operation);
      },
      async resolveLabels(target, options) {
        const operation = operationSignal(options);
        return selectedHost(operation).navigationRows.resolveLabels(workspaceTarget(target), operation);
      },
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

export function createPluginState(observations: PluginObservations, pluginId: string, signal: AbortSignal): PluginStateV6 {
  const state = observations.state.forPlugin(pluginId, signal);
  return Object.freeze<PluginStateV6>({
    getSnapshot() { signal.throwIfAborted(); return state.getSnapshot(); },
    subscribe(listener, options) { signal.throwIfAborted(); return state.subscribe(listener, options); },
  });
}

interface CallbackEnvironment {
  host: BrowserCallbackHost | undefined;
  binding: WorkspacePluginBinding;
  ownerMachineId: string | undefined;
  lifetimeSignal: AbortSignal;
  canContribute: (machineId: string) => boolean;
  observations: PluginObservations;
  backgroundFor: PluginHelpersFor;
}

export function createCallbackHelpers(
  environment: CallbackEnvironment, target: PluginCallbackTarget, signal: AbortSignal,
  verifiedWorkspace?: Workspace, metadataOnly = false, mountSignal?: AbortSignal,
): PluginCallbackHelpers {
  const { host, binding, ownerMachineId, lifetimeSignal, canContribute, observations, backgroundFor } = environment;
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
    signal, lifetimeSignal, backgroundFor,
    ...(mountSignal === undefined ? {} : { mountSignal }),
    state: createPluginState(observations, pluginId, signal),
    onWorkspaceInvalidation(listener, options) {
      signal.throwIfAborted();
      if (machineId === undefined || projectId === undefined || workspaceId === undefined) throw helperError("unavailable", "A workspace is required");
      return observations.invalidations.subscribe(pluginId, signal, (event) => {
        const ids = event.target;
        if (ids.machineId === machineId && ids.projectId === projectId && ids.workspaceId === workspaceId && canContribute(machineId)) {
          return listener(event.invalidation);
        }
      }, options);
    },
    browser: createBrowserControls(host, signal),
    selection: createSelectionControls(host, capturedTarget, signal, pluginId),
    async navigate(destination: PluginNavigationPatchDestination, options?: PluginNavigationOptions) {
      signal.throwIfAborted();
      return requireHost(host).navigate(capturedTarget, destination, options);
    },
    requestRender() {
      signal.throwIfAborted();
      requireHost(host).requestRender();
    },
    for: createHelpersFor(host, (id) => id === undefined || canContribute(id), signal, (nextTarget, operation, nextWorkspace) =>
      createCallbackHelpers(environment, nextTarget, operation ?? signal, nextWorkspace, false, mountSignal)),
    ...(machineId === undefined ? {} : { machine: createMachineHelpers(host, binding, ownerMachineId, machineId, signal, canContribute) }),
    ...(files === undefined ? {} : { files }),
    ...(terminal === undefined ? {} : { terminal }),
    ...(prompt === undefined ? {} : { prompt }),
  });
}

import type {
  MachineLifecycle, MaintenanceTerminal, PluginBrowserControls, PluginCallbackHelpers, PluginCallbackTarget, PluginConversationTarget,
  PluginNavigationOptions, PluginSelectionControls, PluginNavigationPatchDestination, PluginPromptEditorV6, PluginWorkspaceFilesV6, PluginWorkspaceTarget,
  WorkspacePanelTerminal,
} from "../../../plugin-api";
import type { Workspace } from "../api";
import { projectsApi } from "../api/clients";
import { createPluginCatalog } from "./catalog";
import { createPluginBackend } from "./pluginPeer";
import { createPluginProjects } from "./projects";
import { createPluginSessionLifecycle } from "./sessionLifecycle";
import type { WorkspacePluginBinding } from "./types";

/** App-owned facilities supplied without giving the registry access to shell state. */
export interface BrowserCallbackHost {
  machineLifecycle(machineId: string): MachineLifecycle;
  workspaceFiles(target: PluginWorkspaceTarget, signal: AbortSignal, workspace?: Workspace): PluginWorkspaceFilesV6 | undefined;
  resolveFiles(target: PluginWorkspaceTarget, signal: AbortSignal): Promise<PluginWorkspaceFilesV6>;
  prompt(target: PluginConversationTarget, pluginId: string, signal: AbortSignal): PluginPromptEditorV6 | undefined;
  terminal(target: PluginWorkspaceTarget, pluginId: string, signal: AbortSignal, workspace?: Workspace): WorkspacePanelTerminal | undefined;
  maintenanceTerminal(machineId: string, pluginId: string, signal: AbortSignal): MaintenanceTerminal | undefined;
  navigate(target: PluginCallbackTarget, destination: PluginNavigationPatchDestination, options?: PluginNavigationOptions): Promise<void>;
  requestRender(): void;
  browser: PluginBrowserControls;
  selection: PluginSelectionControls;
  requireCurrentTarget(target: PluginCallbackTarget): void;
}

export type CallbackHelpersFactory = (target: PluginCallbackTarget, signal?: AbortSignal, workspace?: Workspace, metadataOnly?: boolean) => PluginCallbackHelpers;

function requireHost(host: BrowserCallbackHost | undefined): BrowserCallbackHost {
  if (host === undefined) throw new Error("Browser callback operations are not available in this host");
  return host;
}

function createBrowserControls(host: BrowserCallbackHost | undefined, signal: AbortSignal): PluginBrowserControls {
  const controls = () => { signal.throwIfAborted(); return requireHost(host).browser; };
  return Object.freeze<PluginBrowserControls>({
    openActionPalette: () => { controls().openActionPalette(); },
    openThemePicker: () => { controls().openThemePicker(); },
    configureAuth: () => controls().configureAuth(),
    logoutAuth: () => controls().logoutAuth(),
    addProject: () => controls().addProject(),
    selectMainView: (view) => { controls().selectMainView(view); },
    reloadPage: () => { controls().reloadPage(); },
    refreshAppData: () => controls().refreshAppData(),
  });
}

function createSelectionControls(host: BrowserCallbackHost | undefined, target: PluginCallbackTarget, signal: AbortSignal): PluginSelectionControls {
  const controls = (depth: keyof PluginCallbackTarget) => {
    signal.throwIfAborted();
    if (target[depth] === undefined) throw new Error(`This callback requires a selected ${depth}`);
    const current = requireHost(host);
    current.requireCurrentTarget(target);
    return current.selection;
  };
  return Object.freeze<PluginSelectionControls>({
    focusPrompt: () => { controls("sessionId").focusPrompt(); },
    selectWorkspaceTool: (tool) => { controls("workspaceId").selectWorkspaceTool(tool); },
    refreshWorkspacePanels: (panelId) => controls("workspaceId").refreshWorkspacePanels(panelId),
    refreshProjectWorkspaces: () => controls("projectId").refreshProjectWorkspaces(),
    checkForPiWebUpdates: () => controls("machineId").checkForPiWebUpdates(),
    startSession: () => controls("workspaceId").startSession(),
    archiveSession: () => controls("sessionId").archiveSession(),
    stopActiveWork: () => controls("sessionId").stopActiveWork(),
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
  const backend = machineId !== undefined && ownerMachineId === machineId ? createPluginBackend(binding, machineId, signal) : undefined;
  const pluginId = binding.registrationPluginId;
  const requireDestination = (id: string) => {
    signal.throwIfAborted();
    if (!canContribute(id)) throw new Error("This plugin is unavailable on the requested machine");
  };
  const files = workspace === undefined ? undefined : host?.workspaceFiles(workspace, signal, verifiedWorkspace);
  const terminal = workspace === undefined ? undefined : host?.terminal(workspace, pluginId, signal, verifiedWorkspace);
  const maintenanceTerminal = machineId === undefined ? undefined : host?.maintenanceTerminal(machineId, pluginId, signal);
  const capturedTarget = Object.freeze({ ...target });
  const prompt = workspace === undefined || sessionId === undefined ? undefined : host?.prompt({ ...workspace, sessionId }, binding.registrationPluginId, signal);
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
    ...(machineId === undefined ? {} : { machine: Object.freeze({
      catalog: createPluginCatalog(machineId, signal),
      projects: createPluginProjects(projectsApi, machineId, signal),
      sessions: createPluginSessionLifecycle(machineId, signal, undefined, requireDestination),
      lifecycle: Object.freeze<MachineLifecycle>({
        async requestRestart(options) {
          signal.throwIfAborted();
          if (host === undefined) throw new Error("Machine restart is not available in this browser host");
          return host.machineLifecycle(machineId).requestRestart(options);
        },
      }),
      ...(backend === undefined ? {} : { backend }),
      ...(maintenanceTerminal === undefined ? {} : { maintenanceTerminal }),
    }) }),
    ...(files === undefined ? {} : { files }),
    ...(terminal === undefined ? {} : { terminal }),
    ...(prompt === undefined ? {} : { prompt }),
    async filesFor(explicitTarget: PluginWorkspaceTarget) {
      const destination = { ...explicitTarget };
      requireDestination(destination.machineId);
      if (host === undefined) throw new Error("Workspace files are not available in this browser host");
      const files = await host.resolveFiles(destination, signal);
      requireDestination(destination.machineId);
      return files;
    },
    promptFor(explicitTarget: PluginConversationTarget) {
      const destination = { ...explicitTarget };
      requireDestination(destination.machineId);
      const prompt = host?.prompt(destination, pluginId, signal);
      if (prompt === undefined) throw new Error("The requested conversation does not own the active prompt");
      return prompt;
    },
  });
}

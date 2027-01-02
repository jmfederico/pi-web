import type { BrowserCallbackHost } from "./callbackHelpers";
import type { PluginRuntimeContext } from "./types";

/** Bare registry fixtures have no shell. Only allow calls on the test's current selection. */
export function testCallbackHost(context?: PluginRuntimeContext, message?: { machine: { id: string }; session: { id: string } }): BrowserCallbackHost {
  const unused = (): never => { throw new Error("Unexpected callback host operation"); };
  return {
    history: unused, machineLifecycle: unused, workspaceFiles: () => undefined, resolveWorkspace: unused, prompt: () => undefined,
    terminal: () => undefined, maintenanceTerminal: () => undefined, navigate: unused, requestRender: unused,
    sessionAttention: unused, browserSessions: unused, runBrowserSessionCommand: unused, navigationOrder: { load: unused, loadedIds: unused, mutate: unused }, onCatalogChange: unused,
    navigationRows: { getSnapshot: unused, attention: unused, currentLabels: unused, workspaceCreation: unused, createWorkspace: unused, openProject: unused, openWorkspace: unused, startSession: unused, openActions: unused, resolveLabels: unused },
    browser: context !== undefined ? { ...context, openSettings: () => { context.piWebUnstable?.openSettings?.(); }, openSessionCleanup: unused } : {
      openActionPalette: unused, openSettings: unused, openThemePicker: unused, openSessionCleanup: unused, addMachine: unused, configureAuth: unused, logoutAuth: unused,
      addProject: unused, selectMainView: unused, reloadPage: unused, refreshAppData: unused,
    },
    selection: {
      focusPrompt: unused, selectWorkspaceTool: unused, refreshWorkspacePanels: unused, refreshProjectWorkspaces: unused,
      checkForPiWebUpdates: unused, startSession: unused, openModelPicker: context?.openModelPicker ?? unused, openThinkingLevelPicker: context?.openThinkingLevelPicker ?? unused,
      reloadSession: context?.reloadSession ?? unused, archiveSession: unused, stopActiveWork: unused,
    },
    currentTarget() {
      const machineId = (context?.state.selectedMachine ?? message?.machine)?.id;
      const workspace = context?.state.selectedWorkspace;
      const projectId = context?.state.selectedProject?.id ?? workspace?.projectId;
      const sessionId = (context?.state.selectedSession ?? message?.session)?.id;
      return {
        ...(machineId === undefined ? {} : { machineId }), ...(projectId === undefined ? {} : { projectId }),
        ...(workspace === undefined ? {} : { workspaceId: workspace.id }), ...(sessionId === undefined ? {} : { sessionId }),
      };
    },
  };
}

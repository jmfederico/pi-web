import type { BrowserCallbackHost } from "./callbackHelpers";
import type { PluginRuntimeContext } from "./types";

/** Bare registry fixtures have no shell. Only allow calls on the test's current selection. */
export function testCallbackHost(context?: PluginRuntimeContext, message?: { machine: { id: string }; session: { id: string } }): BrowserCallbackHost {
  const unused = (): never => { throw new Error("Unexpected callback host operation"); };
  return {
    machineLifecycle: unused, workspaceFiles: () => undefined, resolveFiles: unused, prompt: () => undefined,
    terminal: () => undefined, maintenanceTerminal: () => undefined, navigate: unused, requestRender: unused,
    browser: context ?? {
      openActionPalette: unused, openThemePicker: unused, configureAuth: unused, logoutAuth: unused,
      addProject: unused, selectMainView: unused, reloadPage: unused, refreshAppData: unused,
    },
    selection: {
      focusPrompt: unused, selectWorkspaceTool: unused, refreshWorkspacePanels: unused, refreshProjectWorkspaces: unused,
      checkForPiWebUpdates: unused, startSession: unused, archiveSession: unused, stopActiveWork: unused,
    },
    requireCurrentTarget(target) {
      if (target.machineId !== (context?.state.selectedMachine ?? message?.machine)?.id
        || target.workspaceId !== context?.state.selectedWorkspace?.id
        || target.sessionId !== (context?.state.selectedSession ?? message?.session)?.id) throw new Error("stale test selection");
    },
  };
}

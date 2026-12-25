import type { PiWebPluginV6, PluginActivationContextV6, PluginCapability, PluginRuntimeContextV6, StylesheetIntegrationCapabilityV1 } from "@jmfederico/pi-web/plugin-api";
import { openWorktreeDialog, type WorktreeMode } from "./worktreeDialog.js";
import definitions from "./workflows.messages.js";

const stylesCapability: PluginCapability<StylesheetIntegrationCapabilityV1, 1> = {
  pluginId: "pi-web", id: "stylesheet-integration", version: 1,
  parse(value) {
    if (!isStylesheetIntegration(value)) throw new Error("Invalid stylesheet integration capability v1");
    return value;
  },
};

function isStylesheetIntegration(value: unknown): value is StylesheetIntegrationCapabilityV1 {
  return typeof value === "object" && value !== null
    && "registerRoot" in value && typeof value.registerRoot === "function"
    && "createController" in value && typeof value.createController === "function"
    && "subscribe" in value && typeof value.subscribe === "function";
}

function canCreateWorktree({ state, helpers }: PluginRuntimeContextV6): boolean {
  return state.selectedProject !== undefined && helpers.machine?.backend !== undefined;
}

const plugin = {
  apiVersion: 6,
  name: "Workflows",
  requires: [stylesCapability],
  activate: ({ lifetimeSignal, selection, localization }: Pick<PluginActivationContextV6, "lifetimeSignal" | "selection" | "localization">) => {
    const messages = localization.registerMessages("worktree", definitions);
    let styles: StylesheetIntegrationCapabilityV1 | undefined;
    let closeDialog: (() => void) | undefined;
    let unsubscribe: (() => void) | undefined;
    const close = () => { closeDialog?.(); closeDialog = undefined; unsubscribe?.(); unsubscribe = undefined; };
    lifetimeSignal.addEventListener("abort", close, { once: true });
    const open = (context: PluginRuntimeContextV6, mode: WorktreeMode) => {
      const project = context.state.selectedProject;
      const { machine, navigate, selection: controls } = context.helpers;
      if (!project || !machine?.backend || lifetimeSignal.aborted) return;
      if (!styles) throw new Error("Workflows stylesheet integration not started");
      close();
      const peer = machine.backend.forScope({ kind: "project", projectId: project.id });
      closeDialog = openWorktreeDialog({
        state: context.state, catalog: machine.catalog, projects: machine.projects, navigate,
        refreshProjectWorkspaces: controls.refreshProjectWorkspaces,
      }, peer, mode, localization, messages, styles, () => { closeDialog = undefined; unsubscribe?.(); unsubscribe = undefined; });
      unsubscribe = selection.subscribe((snapshot) => {
        if (snapshot.selectedProject?.id !== project.id || snapshot.selectedMachine?.id !== machine.catalog.machineId) close();
      });
    };
    const common = { get group() { return messages.t("group"); }, enabled: canCreateWorktree, disabledReason: () => messages.t("disabled") };
    return {
      start({ capabilities }) { styles = capabilities.resolve(stylesCapability); },
      contributions: {
        actions: [{
          id: "worktree.create",
          get title() { return messages.t("agentAction"); },
          get description() { return messages.t("agentDescription"); },
          get group() { return common.group; },
          enabled: common.enabled,
          disabledReason: common.disabledReason,
          run: (context: PluginRuntimeContextV6) => { open(context, "agent"); },
        }, {
          id: "worktree.set-path",
          placement: "workspace-create",
          get title() { return messages.t("manualAction"); },
          get description() { return messages.t("manualDescription"); },
          get group() { return common.group; },
          enabled: common.enabled,
          disabledReason: common.disabledReason,
          run: (context: PluginRuntimeContextV6) => { open(context, "manual"); },
        }],
      },
      dispose() { close(); lifetimeSignal.removeEventListener("abort", close); },
    };
  },
} satisfies PiWebPluginV6;

export default plugin;

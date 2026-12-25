import type { MessageActionAvailabilityContext, MessageActionContext, MessageActionContribution, PluginCallbackTarget } from "../../../plugin-api";
import type { Workspace } from "../api";
import type { AppState } from "../appState";
import type { BrowserCallbackHost, CallbackHelpersFactory } from "./callbackHelpers";
import { snapshotDisplayMetadata } from "./displayMetadata";
import type { ApplicationPanelContext, ApplicationPanelContribution, PluginAction, PluginContributions, PluginRuntimeContext, SessionLabelContext, WorkspaceLabelContext, WorkspacePanelContext, WorkspacePanelContribution, WorkspacePanelNavigationV1 } from "./types";

import { messageActionWorkspace } from "./messageActions";

const panelQueryFreshness = new WeakMap<WorkspacePanelNavigationV1, () => boolean>();

export function bindPanelQueryFreshness(navigation: WorkspacePanelNavigationV1, isCurrent: () => boolean): WorkspacePanelNavigationV1 {
  panelQueryFreshness.set(navigation, isCurrent);
  return navigation;
}

function targetFor(machineId: string | undefined, workspace: Workspace | undefined, sessionId?: string, projectId = workspace?.projectId): PluginCallbackTarget {
  const effectiveProjectId = workspace?.projectId ?? projectId;
  return {
    ...(machineId === undefined ? {} : { machineId }),
    ...(effectiveProjectId === undefined ? {} : { projectId: effectiveProjectId }),
    ...(workspace === undefined ? {} : { workspaceId: workspace.id }),
    ...(sessionId === undefined ? {} : { sessionId }),
  };
}

function selectedSessionIn(state: AppState, machineId: string | undefined, workspace: Workspace | undefined): string | undefined {
  return machineId !== undefined && machineId === state.selectedMachine?.id && workspace !== undefined
    && workspace.projectId === state.selectedWorkspace?.projectId && workspace.id === state.selectedWorkspace.id
    ? state.selectedSession?.id : undefined;
}

const sharedAliases = ["catalog", "sessions", "backend", "lifecycle", "projects", "navigate", "prompt", "terminal", "maintenanceTerminal", "files", "host",
  "openActionPalette", "openThemePicker", "configureAuth", "logoutAuth", "addProject", "selectMainView", "reloadPage", "refreshAppData", "refreshFiles",
  "focusPrompt", "selectWorkspaceTool", "openTerminal", "refreshWorkspacePanels", "refreshProjectWorkspaces", "checkForPiWebUpdates",
  "startSession", "archiveSession", "stopActiveWork"];

/** Internal contribution types represent opaque callbacks. Build the v6 input only at dispatch,
 * after the normal host scope/ownership checks and before external state projection. */
export function withV6InteractiveHelpers(
  contributions: PluginContributions,
  factory: CallbackHelpersFactory,
  host: BrowserCallbackHost | undefined,
): PluginContributions {
  const shared = <Context extends object>(context: Context, target: PluginCallbackTarget, workspace?: Workspace) => {
    const expanded = { ...context, helpers: factory(target, undefined, workspace) };
    for (const alias of sharedAliases) Reflect.deleteProperty(expanded, alias);
    return expanded;
  };
  const actionInput = (context: PluginRuntimeContext) => {
    const { selectedMachine, selectedProject, selectedWorkspace } = context.state;
    const machineId = selectedMachine?.id;
    const target = targetFor(machineId, selectedWorkspace, selectedSessionIn(context.state, machineId, selectedWorkspace), selectedProject?.id);
    const expanded = shared(context, target, selectedWorkspace);
    const guard = <Args extends unknown[], Result>(depth: keyof PluginCallbackTarget, callback: (...args: Args) => Result) => (...args: Args): Result => {
      expanded.helpers.signal.throwIfAborted();
      if (target[depth] === undefined || host === undefined) throw new Error("This action has no current target for the requested operation");
      host.requireCurrentTarget(target);
      return callback(...args);
    };
    return {
      ...expanded,
      // Built-in actions also use host-private operations. Do not let those closures retarget either.
      ...(context.piWebUnstable?.openMcpAuth === undefined ? {} : { piWebUnstable: {
        ...context.piWebUnstable, openMcpAuth: guard("sessionId", context.piWebUnstable.openMcpAuth),
      } }),
      openModelPicker: guard("sessionId", context.openModelPicker),
      openThinkingLevelPicker: guard("sessionId", context.openThinkingLevelPicker),
      refreshSelectedMachine: guard("machineId", context.refreshSelectedMachine),
      removeSelectedMachine: guard("machineId", context.removeSelectedMachine),
      openSelectedMachine: guard("machineId", context.openSelectedMachine),
      deleteWorkspace: guard("workspaceId", context.deleteWorkspace),
      archiveSessionWithDescendants: guard("sessionId", context.archiveSessionWithDescendants),
      restoreSession: guard("sessionId", context.restoreSession),
      reloadSession: guard("sessionId", context.reloadSession),
      deleteCachedNewSession: guard("sessionId", context.deleteCachedNewSession),
    };
  };
  const panelInput = <Context extends ApplicationPanelContext | WorkspacePanelContext>(context: Context) => {
    const expanded = shared(context, targetFor(context.machine.id, context.workspace,
      selectedSessionIn(context.state, context.machine.id, context.workspace), context.state.selectedProject?.id), context.workspace);
    const { navigation } = context;
    if (navigation === undefined) return expanded;
    const requireCurrent = () => {
      expanded.helpers.signal.throwIfAborted();
      if (panelQueryFreshness.get(navigation)?.() !== true) throw new Error("This plugin panel's query context is no longer current");
    };
    const patch = navigation.patch?.bind(navigation);
    return {
      ...expanded,
      navigation: Object.freeze<typeof navigation>({
        ...navigation,
        set(key, value, options) {
          requireCurrent();
          navigation.set(key, value, options);
        },
        ...(patch === undefined ? {} : { patch(values, options) {
          requireCurrent();
          patch(values, options);
        } }),
      }),
    };
  };
  const applicationInput = (context: ApplicationPanelContext) => panelInput(context);
  const workspaceInput = (context: WorkspacePanelContext) => panelInput(context);
  const workspaceLabelInput = (context: WorkspaceLabelContext) => shared(context, targetFor(context.machine.id, context.workspace), context.workspace);
  const sessionLabelInput = (context: SessionLabelContext) => shared(context, targetFor(context.machine.id, context.workspace, context.session.id), context.workspace);
  const messageInput = <Context extends Pick<MessageActionAvailabilityContext, "machine" | "session">>(context: Context) => {
    const workspace = messageActionWorkspace(context.session);
    return shared(context, targetFor(context.machine.id, workspace, context.session.id), workspace);
  };
  const entryRunInput = (context: MessageActionContext) => {
    const expanded = messageInput(context);
    const guard = (act: () => Promise<void>) => async () => {
      expanded.helpers.signal.throwIfAborted();
      if (host === undefined) throw new Error("Message history is not available in this host");
      host.requireCurrentTarget(expanded.helpers.target);
      return act();
    };
    return { ...expanded, history: { fork: guard(context.history.fork), goBack: guard(context.history.goBack) } };
  };
  const wrap = <Context, Args extends unknown[], Result>(input: (context: Context) => NoInfer<Context>, callback: (context: Context, ...args: Args) => Result) =>
    (context: Context, ...args: Args): Result => callback(input(context), ...args);
  return {
    ...contributions,
    ...(contributions.actions === undefined ? {} : { actions: contributions.actions.map((action) => {
      const { enabled, disabledReason, run } = action;
      return snapshotDisplayMetadata<PluginAction>(action, {
        ...action,
        ...(enabled === undefined ? {} : { enabled: wrap(actionInput, enabled) }),
        ...(disabledReason === undefined ? {} : { disabledReason: wrap(actionInput, disabledReason) }),
        run: wrap(actionInput, run),
      });
    }) }),
    ...(contributions.applicationPanels === undefined ? {} : { applicationPanels: contributions.applicationPanels.map((panel) => {
      const { visible, badge, onInvalidate, render } = panel;
      return snapshotDisplayMetadata<ApplicationPanelContribution>(panel, {
        ...panel,
        ...(visible === undefined ? {} : { visible: wrap(applicationInput, visible) }),
        ...(badge === undefined ? {} : { badge: wrap(applicationInput, badge) }),
        ...(onInvalidate === undefined ? {} : { onInvalidate: wrap(applicationInput, onInvalidate) }),
        render: wrap(applicationInput, render),
      });
    }) }),
    ...(contributions.workspacePanels === undefined ? {} : { workspacePanels: contributions.workspacePanels.map((panel) => {
      const { visible, fileOpenQuery, badge, onInvalidate, render } = panel;
      return snapshotDisplayMetadata<WorkspacePanelContribution>(panel, {
        ...panel,
        ...(visible === undefined ? {} : { visible: wrap(workspaceInput, visible) }),
        ...(fileOpenQuery === undefined ? {} : { fileOpenQuery: wrap(workspaceInput, fileOpenQuery) }),
        ...(badge === undefined ? {} : { badge: wrap(workspaceInput, badge) }),
        ...(onInvalidate === undefined ? {} : { onInvalidate: wrap(workspaceInput, onInvalidate) }),
        render: wrap(workspaceInput, render),
      });
    }) }),
    ...(contributions.workspaceLabels === undefined ? {} : { workspaceLabels: contributions.workspaceLabels.map(({ visible, items, ...label }) => ({
      ...label,
      ...(visible === undefined ? {} : { visible: wrap(workspaceLabelInput, visible) }),
      items: wrap(workspaceLabelInput, items),
    })) }),
    ...(contributions.sessionLabels === undefined ? {} : { sessionLabels: contributions.sessionLabels.map(({ visible, items, ...label }) => ({
      ...label,
      ...(visible === undefined ? {} : { visible: wrap(sessionLabelInput, visible) }),
      items: wrap(sessionLabelInput, items),
    })) }),
    ...(contributions.messageActions === undefined ? {} : { messageActions: contributions.messageActions.map((action) => action.target === "display"
      ? wrapMessageAction(action, messageInput, messageInput) : wrapMessageAction(action, messageInput, entryRunInput)) }),
  };
}

function wrapMessageAction<Availability, Run, Action extends Pick<MessageActionContribution, "title" | "icon">>(
  action: Action & {
    visible?: (input: Availability) => boolean;
    enabled?: (input: Availability) => boolean;
    ariaLabel?: (input: Availability) => string;
    run: (input: Run) => ReturnType<MessageActionContribution["run"]>;
  },
  input: (context: NoInfer<Availability>) => Availability,
  runInput: (context: NoInfer<Run>) => Run,
): Action {
  const { visible, enabled, ariaLabel, run } = action;
  return snapshotDisplayMetadata(action, {
    ...action,
    ...(visible === undefined ? {} : { visible: (context: Availability) => visible(input(context)) }),
    ...(enabled === undefined ? {} : { enabled: (context: Availability) => enabled(input(context)) }),
    ...(ariaLabel === undefined ? {} : { ariaLabel: (context: Availability) => ariaLabel(input(context)) }),
    run: (context: Run) => run(runInput(context)),
  });
}

import type { DisplayedMessageActionAvailabilityContext, DisplayedMessageActionContext, MessageActionContext, MessageActionContribution, PluginCallbackTarget, PluginPanelNavigationV6 } from "../../../plugin-api";
import type { Workspace } from "../api";
import type { AppState } from "../appState";
import { requireSelected, type BrowserCallbackHost, type CallbackHelpersFactory } from "./callbackHelpers";
import { snapshotDisplayMetadata } from "./displayMetadata";
import type { ApplicationPanelContext, ApplicationPanelContribution, PluginAction, PluginContributions, PluginRuntimeContext, SessionLabelContext, WorkspaceLabelContext, WorkspacePanelContext, WorkspacePanelContribution, WorkspacePanelNavigationV1 } from "./types";
import { helperError } from "./helperError";
import { messageActionWorkspace } from "./messageActions";
import { v6Callback } from "./v6Callback";

const panelQueryFreshness = new WeakMap<WorkspacePanelNavigationV1, () => boolean>();

export function bindPanelQueryFreshness(navigation: WorkspacePanelNavigationV1, isCurrent: () => boolean): WorkspacePanelNavigationV1 {
  panelQueryFreshness.set(navigation, isCurrent);
  return navigation;
}

function panelNavigation(navigation: WorkspacePanelNavigationV1, signal: AbortSignal): PluginPanelNavigationV6 {
  const { contributionId, query } = navigation;
  const patch: PluginPanelNavigationV6["patch"] = (values, options) => {
    signal.throwIfAborted();
    if (panelQueryFreshness.get(navigation)?.() !== true) throw helperError("not-selected", "This plugin panel's query context is no longer current");
    if (navigation.patch === undefined) throw helperError("unavailable", "Panel queries are not available in this host");
    navigation.patch(values, options);
  };
  return Object.freeze<PluginPanelNavigationV6>({ contributionId, query, patch, set: (key, value, options) => { patch({ [key]: value }, options); } });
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

/** Internal contribution types represent opaque callbacks. Build the v6 input only at dispatch,
 * after the normal host scope/ownership checks and before external state projection. Inputs are
 * built field by field so host-private context never reaches a plugin. */
export function withV6InteractiveHelpers(
  contributions: PluginContributions,
  factory: CallbackHelpersFactory,
  host: BrowserCallbackHost | undefined,
  /** Built-in commands also need operations that are not public API. */
  core = false,
): PluginContributions {
  const actionInput = (context: PluginRuntimeContext) => {
    const { selectedMachine, selectedProject, selectedWorkspace } = context.state;
    const machineId = selectedMachine?.id;
    const target = targetFor(machineId, selectedWorkspace, selectedSessionIn(context.state, machineId, selectedWorkspace), selectedProject?.id);
    const helpers = factory(target, undefined, selectedWorkspace);
    const input = { state: context.state, helpers };
    if (!core) return input;
    const guard = <Args extends unknown[], Result>(depth: keyof PluginCallbackTarget, callback: (...args: Args) => Result) => (...args: Args): Result => {
      helpers.signal.throwIfAborted();
      requireSelected(host, target, depth);
      return callback(...args);
    };
    return {
      ...input,
      // Do not let these closures retarget either.
      ...(context.piWebUnstable?.openMcpAuth === undefined ? {} : { piWebUnstable: {
        openMcpAuth: guard("sessionId", context.piWebUnstable.openMcpAuth),
      } }),
      refreshSelectedMachine: guard("machineId", context.refreshSelectedMachine),
      removeSelectedMachine: guard("machineId", context.removeSelectedMachine),
      openSelectedMachine: guard("machineId", context.openSelectedMachine),
      deleteWorkspace: guard("workspaceId", context.deleteWorkspace),
      archiveSessionWithDescendants: guard("sessionId", context.archiveSessionWithDescendants),
      restoreSession: guard("sessionId", context.restoreSession),
      deleteCachedNewSession: guard("sessionId", context.deleteCachedNewSession),
    };
  };
  const panelInput = (context: ApplicationPanelContext | WorkspacePanelContext, mountSignal?: AbortSignal) => {
    const { machine, workspace, state, navigation } = context;
    const helpers = factory(targetFor(machine.id, workspace, selectedSessionIn(state, machine.id, workspace), state.selectedProject?.id), undefined, workspace, false, mountSignal);
    return {
      machine, state, helpers,
      ...(workspace === undefined ? {} : { workspace }),
      ...(navigation === undefined ? {} : { navigation: panelNavigation(navigation, helpers.signal) }),
    };
  };
  const panelRender = (render: ApplicationPanelContribution["render"] | WorkspacePanelContribution["render"]) => {
    const invoke = v6Callback<(input: object) => ReturnType<typeof render>>(render);
    return (context: ApplicationPanelContext | WorkspacePanelContext, mountSignal?: AbortSignal) => invoke(panelInput(context, mountSignal));
  };
  const workspaceLabelInput = ({ machine, workspace, state }: WorkspaceLabelContext) =>
    ({ machine, workspace, state, helpers: factory(targetFor(machine.id, workspace), undefined, workspace) });
  const sessionLabelInput = ({ machine, workspace, session, state }: SessionLabelContext) =>
    ({ machine, workspace, session, state, helpers: factory(targetFor(machine.id, workspace, session.id), undefined, workspace) });
  const messageInput = ({ machine, session, message }: DisplayedMessageActionAvailabilityContext) => {
    const workspace = messageActionWorkspace(session);
    return { machine, session, message, helpers: factory(targetFor(machine.id, workspace, session.id), undefined, workspace) };
  };
  const messageRunInput = (context: DisplayedMessageActionContext) =>
    ({ ...messageInput(context), ...(context.workspace === undefined ? {} : { workspace: context.workspace }) });
  const entryRunInput = (context: MessageActionContext) => {
    const input = messageRunInput(context);
    const guard = (act: () => Promise<void>) => async () => {
      input.helpers.signal.throwIfAborted();
      requireSelected(host, input.helpers.target, "sessionId");
      return act();
    };
    return { ...input, history: Object.freeze({ fork: guard(context.history.fork), goBack: guard(context.history.goBack) }) };
  };
  const wrap = <Context, Args extends unknown[], Result>(input: (context: Context) => object, callback: (context: Context, ...args: Args) => Result) => {
    const invoke = v6Callback<(context: object, ...args: Args) => Result>(callback);
    return (context: Context, ...args: Args): Result => invoke(input(context), ...args);
  };
  const wrapMessageAction = <Availability, Run, Action extends Pick<MessageActionContribution, "title" | "icon">>(
    action: Action & {
      visible?: (input: Availability) => boolean;
      enabled?: (input: Availability) => boolean;
      ariaLabel?: (input: Availability) => string;
      run: (input: Run) => ReturnType<MessageActionContribution["run"]>;
    },
    input: (context: Availability) => object,
    runInput: (context: Run) => object,
  ): Action => {
    const { visible, enabled, ariaLabel, run } = action;
    return snapshotDisplayMetadata(action, {
      ...action,
      ...(visible === undefined ? {} : { visible: wrap(input, visible) }),
      ...(enabled === undefined ? {} : { enabled: wrap(input, enabled) }),
      ...(ariaLabel === undefined ? {} : { ariaLabel: wrap(input, ariaLabel) }),
      run: wrap(runInput, run),
    });
  };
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
        ...(visible === undefined ? {} : { visible: wrap(panelInput, visible) }),
        ...(badge === undefined ? {} : { badge: wrap(panelInput, badge) }),
        ...(onInvalidate === undefined ? {} : { onInvalidate: wrap(panelInput, onInvalidate) }),
        render: panelRender(render),
      });
    }) }),
    ...(contributions.workspacePanels === undefined ? {} : { workspacePanels: contributions.workspacePanels.map((panel) => {
      const { visible, fileOpenQuery, badge, onInvalidate, render } = panel;
      return snapshotDisplayMetadata<WorkspacePanelContribution>(panel, {
        ...panel,
        ...(visible === undefined ? {} : { visible: wrap(panelInput, visible) }),
        ...(fileOpenQuery === undefined ? {} : { fileOpenQuery: wrap(panelInput, fileOpenQuery) }),
        ...(badge === undefined ? {} : { badge: wrap(panelInput, badge) }),
        ...(onInvalidate === undefined ? {} : { onInvalidate: wrap(panelInput, onInvalidate) }),
        render: panelRender(render),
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
      ? wrapMessageAction(action, messageInput, messageRunInput) : wrapMessageAction(action, messageInput, entryRunInput)) }),
  };
}

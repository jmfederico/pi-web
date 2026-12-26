import type { PiWebPluginV6, PluginRuntimeState, PluginSelectedSession, PluginSelectionSnapshot, PluginStateSnapshotV6 } from "../../../plugin-api";
import { isSessionActive } from "../../../shared/activity";
import type { AppState } from "../appState";
import type { SessionInfo } from "../api";
import type { ApplicationPanelContribution, PiWebPlugin, PluginAction, WorkspacePanelContribution } from "./types";
import { snapshotDisplayMetadata } from "./displayMetadata";

/** The public row/selection projection never exposes private session paths or message text. */
export function publicPluginSession(
  session: Pick<SessionInfo, "id" | "cwd" | "name" | "metadata" | "archived"> & { clientPendingStart?: boolean },
): PluginSelectedSession {
  return {
    id: session.id,
    cwd: session.cwd,
    ...(session.name === undefined ? {} : { name: session.name }),
    ...(session.metadata === undefined ? {} : { metadata: structuredClone(session.metadata) }),
    archived: session.archived === true,
    pending: session.clientPendingStart === true,
  };
}

/** Copy only documented selection; plugins never receive the selected SessionInfo object. */
export function publicPluginSelection(state: AppState): PluginSelectionSnapshot {
  const session = state.selectedSession;
  const machine = state.selectedMachine;
  const project = state.selectedProject;
  const workspace = state.selectedWorkspace;
  return {
    ...(machine === undefined ? {} : { selectedMachine: { id: machine.id, name: machine.name, kind: machine.kind } }),
    ...(project === undefined ? {} : { selectedProject: { id: project.id, name: project.name, path: project.path } }),
    ...(workspace === undefined ? {} : { selectedWorkspace: {
      id: workspace.id, projectId: workspace.projectId, path: workspace.path, label: workspace.label, isMain: workspace.isMain,
      ...(workspace.provider === undefined ? {} : { provider: workspace.provider }),
      ...(workspace.removal === undefined ? {} : { removal: workspace.removal }),
    } }),
    ...(session === undefined ? {} : { selectedSession: publicPluginSession(session) }),
  };
}

export function publicPluginState(state: AppState): PluginRuntimeState {
  return {
    ...publicPluginSelection(state),
    ...(state.workspaceTool === undefined ? {} : { workspaceTool: state.workspaceTool }),
    mainView: state.mainView,
    ...(state.piWebStatus === undefined ? {} : { piWebStatus: state.piWebStatus }),
  };
}

/** Live session data belongs to the open chat, never to an arbitrary callback target. */
export function publicPluginSnapshot(state: AppState): PluginStateSnapshotV6 {
  const { selectedSession, ...browser } = publicPluginState(state);
  if (selectedSession === undefined) return browser;
  const model = state.status?.sessionId === selectedSession.id ? state.status.model : undefined;
  return { ...browser, selectedSession: {
    ...selectedSession,
    busy: state.sendingPrompts[selectedSession.id] === true || isSessionActive(state.status, state.activity),
    ...(model?.provider === undefined || model.id === undefined ? {} : { model: { provider: model.provider, id: model.id } }),
  } };
}

/** Adapt external callbacks at the host boundary while core plugins retain internal state. */
export function adaptPublicPlugin(source: PiWebPlugin | PiWebPluginV6): PiWebPlugin {
  // Internal types are v5-shaped. The registry builds v6 inputs separately, at dispatch.
  // oxlint-disable-next-line typescript/consistent-type-assertions -- See above; the two contracts are deliberately unrelated.
  const plugin = source as PiWebPlugin;

  function publicContext<Context extends { state: AppState }>(context: Context): Context {
    // The loader represents opaque external callbacks with internal types. Keep
    // the new lifecycle capability out of the frozen v4 callback contract.
    const projected = { ...context, state: plugin.apiVersion === 6 ? publicPluginSnapshot(context.state) : publicPluginState(context.state) };
    if (plugin.apiVersion === 4) Reflect.deleteProperty(projected, "lifecycle");
    return projected;
  }

  return {
    ...plugin,
    async activate(context) {
      const activation = await plugin.activate(context);
      const { actions, applicationPanels, workspacePanels, workspaceLabels, sessionLabels } = activation.contributions;
      return {
        ...activation,
        ...(activation.start === undefined ? {} : { start: activation.start.bind(activation) }),
        ...(activation.dispose === undefined ? {} : { dispose: activation.dispose.bind(activation) }),
        contributions: {
          ...activation.contributions,
          ...(actions === undefined ? {} : { actions: actions.map((action) => {
            const { enabled, disabledReason, run } = action;
            return snapshotDisplayMetadata<PluginAction>(action, {
              ...action,
              ...(enabled === undefined ? {} : { enabled: (context) => enabled(publicContext(context)) }),
              ...(disabledReason === undefined ? {} : { disabledReason: (context) => disabledReason(publicContext(context)) }),
              run: (context) => run(publicContext(context)),
            });
          }) }),
          ...(applicationPanels === undefined ? {} : { applicationPanels: applicationPanels.map((panel) => {
            const { visible, badge, onInvalidate, render } = panel;
            return snapshotDisplayMetadata<ApplicationPanelContribution>(panel, {
              ...panel,
              ...(visible === undefined ? {} : { visible: (context) => visible(publicContext(context)) }),
              ...(badge === undefined ? {} : { badge: (context) => badge(publicContext(context)) }),
              ...(onInvalidate === undefined ? {} : { onInvalidate: (context) => onInvalidate(publicContext(context)) }),
              render: (context) => render(publicContext(context)),
            });
          }) }),
          ...(workspacePanels === undefined ? {} : { workspacePanels: workspacePanels.map((panel) => {
            const { visible, fileOpenQuery, badge, onInvalidate, render } = panel;
            return snapshotDisplayMetadata<WorkspacePanelContribution>(panel, {
              ...panel,
              ...(visible === undefined ? {} : { visible: (context) => visible(publicContext(context)) }),
              ...(fileOpenQuery === undefined ? {} : { fileOpenQuery: (context, path) => fileOpenQuery(publicContext(context), path) }),
              ...(badge === undefined ? {} : { badge: (context) => badge(publicContext(context)) }),
              ...(onInvalidate === undefined ? {} : { onInvalidate: (context, invalidation) => onInvalidate(publicContext(context), invalidation) }),
              render: (context) => render(publicContext(context)),
            });
          }) }),
          ...(workspaceLabels === undefined ? {} : { workspaceLabels: workspaceLabels.map(({ visible, items, ...label }) => ({
            ...label,
            ...(visible === undefined ? {} : { visible: (context) => visible(publicContext(context)) }),
            items: (context) => items(publicContext(context)),
          })) }),
          ...(sessionLabels === undefined ? {} : { sessionLabels: sessionLabels.map(({ visible, items, ...label }) => ({
            ...label,
            ...(visible === undefined ? {} : { visible: (context) => visible(publicContext(context)) }),
            items: (context) => items(publicContext(context)),
          })) }),
        },
      };
    },
  };
}

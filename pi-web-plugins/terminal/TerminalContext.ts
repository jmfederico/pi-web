import type { ApplicationPanelContextV6, PluginMachine, PluginPeer, Workspace, WorkspaceHost, PluginPanelNavigationV6 } from "@jmfederico/pi-web/plugin-api";

export interface TerminalNavigation extends Pick<PluginPanelNavigationV6, "contributionId" | "query"> {
  /** False when a newer panel context owns the URL. Selection reconciles again with that one. */
  readonly set: (...args: Parameters<PluginPanelNavigationV6["set"]>) => unknown;
}

function terminalNavigation({ contributionId, query, set }: PluginPanelNavigationV6): TerminalNavigation {
  return { contributionId, query, set: (...args) => {
    try {
      set(...args);
      return true;
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "not-selected") return false;
      throw error;
    }
  } };
}

export interface WorkspaceTerminalBinding {
  readonly scope: "workspace";
  readonly workspace: Workspace;
  readonly peer: PluginPeer;
  readonly navigation?: TerminalNavigation;
}

export interface MaintenanceTerminalBinding {
  readonly scope: "maintenance";
  readonly peer: PluginPeer;
}

export type TerminalBinding = WorkspaceTerminalBinding | MaintenanceTerminalBinding;
export type TerminalScope = TerminalBinding["scope"];

/** Each authority is complete and explicit; the view never infers it from peer identity. */
export interface TerminalContext {
  readonly machine: PluginMachine;
  readonly host: WorkspaceHost;
  readonly workspace?: WorkspaceTerminalBinding;
  readonly maintenance?: MaintenanceTerminalBinding;
}

export function applicationTerminalContext(context: Pick<ApplicationPanelContextV6, "machine" | "helpers" | "workspace" | "navigation">): TerminalContext {
  const { workspace, helpers, navigation } = context;
  const { backend } = helpers.machine;
  return {
    machine: context.machine,
    host: { requestRender: helpers.requestRender },
    ...(backend === undefined ? {} : {
      maintenance: { scope: "maintenance" as const, peer: backend.forScope({ kind: "machine" }) },
      ...(workspace === undefined ? {} : {
        workspace: {
          scope: "workspace" as const,
          workspace,
          peer: backend.forScope({ kind: "workspace", projectId: workspace.projectId, workspaceId: workspace.id }),
          ...(navigation === undefined ? {} : { navigation: terminalNavigation(navigation) }),
        },
      }),
    }),
  };
}

export function terminalBinding(context: TerminalContext, scope: TerminalScope): TerminalBinding {
  const binding = scope === "maintenance" ? context.maintenance : context.workspace;
  if (binding === undefined) throw new Error(`Required Terminal ${scope} binding is unavailable`);
  return binding;
}

export function terminalBindings(context: TerminalContext): TerminalBinding[] {
  const bindings: TerminalBinding[] = [];
  if (context.workspace !== undefined) bindings.push(context.workspace);
  if (context.maintenance !== undefined) bindings.push(context.maintenance);
  return bindings;
}

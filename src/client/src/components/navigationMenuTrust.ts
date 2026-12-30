import type { ReactiveControllerHost } from "lit";
import { trustApi, workspacesApi, type Project, type Workspace } from "../api";
import { projectWorkspaceMessages as messages } from "../projectWorkspaceMessages";
import type { TrustMenuState } from "./trustMenuControl";

interface TrustTarget {
  key: string;
  machineId: string;
  projectId: string;
  workspaceId: () => string | Promise<string>;
}

interface ResolvedTrust extends TrustMenuState { workspaceId?: string }

export function projectRootTrustTarget(project: Project, machineId: string): TrustTarget {
  return {
    key: JSON.stringify([machineId, project.id, project.path]), machineId, projectId: project.id,
    workspaceId: async () => {
      const workspaces = await workspacesApi.workspaces(project.id, machineId);
      // A provider's main workspace need not be the project root.
      const root = workspaces.find((workspace) => workspace.projectId === project.id && workspace.path === project.path);
      if (root === undefined) throw new Error(messages.t("trustRootUnavailable"));
      return root.id;
    },
  };
}

export function workspaceTrustTarget(workspace: Workspace, machineId: string): TrustTarget {
  return {
    key: JSON.stringify([machineId, workspace.projectId, workspace.id, workspace.path]), machineId, projectId: workspace.projectId,
    workspaceId: () => workspace.id,
  };
}

/** Scope each trust request to the machine and row that opened the menu. */
export class NavigationMenuTrust {
  private readonly states = new Map<string, ResolvedTrust>();

  constructor(private readonly host: ReactiveControllerHost) {}

  state(target: TrustTarget): TrustMenuState | undefined { return this.states.get(target.key); }

  async load(target: TrustTarget): Promise<void> {
    const existing = this.states.get(target.key);
    if (existing?.loading === true || existing?.saving === true) return;
    this.update(target, { loading: true });
    try {
      const workspaceId = await target.workspaceId();
      const result = await trustApi.workspaceTrust(target.projectId, workspaceId, target.machineId);
      this.update(target, { workspaceId, trusted: result.trusted });
    } catch (error) {
      this.update(target, { error: error instanceof Error ? error.message : String(error) });
    }
  }

  async set(target: TrustTarget, trusted: boolean): Promise<void> {
    const existing = this.states.get(target.key);
    if (existing?.workspaceId === undefined || existing.trusted === undefined || existing.loading === true || existing.saving === true) return;
    const { workspaceId } = existing;
    this.update(target, { workspaceId, trusted, saving: true });
    try {
      const result = await trustApi.setWorkspaceTrust(target.projectId, workspaceId, trusted, target.machineId);
      this.update(target, { workspaceId, trusted: result.trusted });
    } catch (error) {
      this.update(target, { ...existing, error: error instanceof Error ? error.message : String(error) });
    }
  }

  private update(target: TrustTarget, state: ResolvedTrust): void {
    this.states.set(target.key, state);
    this.host.requestUpdate();
  }
}

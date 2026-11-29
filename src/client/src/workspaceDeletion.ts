import { localization } from "./localization/browser";
import definitions from "./workspaceRemoval.messages";
import { workspaceDeleteOperation, workspaceDeleteOperationMetadataKey, targetWorkspaceIdMetadataKey } from "../../shared/workspaceDeletion";
import type { AppState } from "./appState";
import type { TerminalCommandRun, Workspace } from "./api";

export { workspaceDeleteOperation, workspaceDeletionMetadata } from "../../shared/workspaceDeletion";

const messages = localization.registerMessages("core.workspaceRemoval", definitions);

/** Removal availability and wording come from the current owner, never inferred from Git fields. */
export function canDeleteWorkspace(workspace: Workspace | undefined): boolean {
  return workspace?.removal !== undefined && !workspace.isMain;
}

export function workspaceRemovalActionLabel(workspace: Workspace): string | undefined {
  return workspace.removal?.localization?.kind === "gitWorktree"
    ? messages.t("gitAction") : workspace.removal?.actionLabel;
}

export function workspaceRemovalConfirmation(workspace: Workspace): string | undefined {
  const presentation = workspace.removal?.localization;
  return presentation?.kind === "gitWorktree"
    ? messages.t("gitConfirmation", { label: presentation.label, path: presentation.path, command: "git worktree remove" })
    : workspace.removal?.confirmation;
}

export function workspaceDeletionRunFilter(): { metadata: Record<string, string> } {
  return { metadata: { [workspaceDeleteOperationMetadataKey]: workspaceDeleteOperation } };
}

export function latestWorkspaceDeletionRuns(runs: TerminalCommandRun[]): Record<string, TerminalCommandRun> {
  const latest: Record<string, TerminalCommandRun> = {};
  for (const run of runs) {
    const workspaceId = targetWorkspaceIdForRun(run);
    if (workspaceId === undefined) continue;
    const current = latest[workspaceId];
    if (current === undefined || run.createdAt.localeCompare(current.createdAt) >= 0) latest[workspaceId] = run;
  }
  return latest;
}

type WorkspaceRemovalStatus = "removing" | "failed";
export type WorkspaceRemovalStatuses = ReadonlyMap<string, WorkspaceRemovalStatus>;

/** Only rows with a removal status have a run whose output can be requested. */
export function workspaceRemovalStatuses(runs: Readonly<Record<string, TerminalCommandRun>>): WorkspaceRemovalStatuses {
  const statuses = new Map<string, WorkspaceRemovalStatus>();
  for (const [workspaceId, run] of Object.entries(runs)) {
    if (run.status === "failed") statuses.set(workspaceId, "failed");
    else if (isWorkspaceDeletionRunPending(run)) statuses.set(workspaceId, "removing");
  }
  return statuses;
}

export function isWorkspaceDeletionPending(state: Pick<AppState, "workspaceDeletionRuns">, workspace: Workspace | undefined): boolean {
  if (workspace === undefined) return false;
  const run = state.workspaceDeletionRuns[workspace.id];
  return run !== undefined && isWorkspaceDeletionRunPending(run);
}

export function targetWorkspaceIdForRun(run: TerminalCommandRun): string | undefined {
  return run.metadata[targetWorkspaceIdMetadataKey];
}

export function isWorkspaceDeletionRunPending(run: TerminalCommandRun): boolean {
  return run.status === "queued" || run.status === "running";
}


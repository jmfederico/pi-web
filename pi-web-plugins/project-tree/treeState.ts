import type { PluginCatalog, PluginCatalogProject, PluginCatalogWorkspace, PluginSessionSnapshot, PluginSessionsV6, PluginStateSnapshotV6, PluginWorkspaceSelection } from "@jmfederico/pi-web/plugin-api";

export class TreeList<Row> {
  rows: readonly Row[] | undefined;
  error: string | undefined;
  pending: Promise<void> | undefined;
  private stale = true;

  constructor(private readonly read: () => Promise<readonly Row[]>, private readonly signal: AbortSignal, private readonly changed: () => void) {}

  invalidate(): void { this.stale = true; }

  load(refresh = false): Promise<void> {
    if (refresh) this.invalidate();
    if (this.pending !== undefined) return this.pending;
    if (this.signal.aborted || (!this.stale && this.rows !== undefined)) return Promise.resolve();
    this.stale = false;
    this.error = undefined;
    this.pending = this.read().then((rows) => { this.rows = rows; }, (error: unknown) => { this.error = errorText(error); }).then(async () => {
      this.pending = undefined;
      if (this.signal.aborted) return;
      // An event received during the read may not be reflected in its response.
      if (this.stale) await this.load();
      else this.changed();
    });
    this.changed();
    return this.pending;
  }
}

export interface ProjectBranch {
  readonly workspaces: TreeList<PluginCatalogWorkspace>;
  readonly children: Map<string, WorkspaceBranch>;
  expanded: boolean;
}

export interface WorkspaceBranch {
  readonly target: PluginWorkspaceSelection;
  readonly sessions: TreeList<PluginSessionSnapshot>;
  readonly savingPins: Set<string>;
  expanded: boolean;
  archived: boolean;
}

interface Batch {
  readonly workspace: WorkspaceBranch;
  readonly checked: Set<string>;
  saving: boolean;
}

export interface BatchResult {
  readonly archived: boolean;
  readonly updated: number;
  readonly failed: number;
  readonly firstError: string | undefined;
}

export class ProjectTreeState {
  private readonly lifetime = new AbortController();
  private previous: PluginStateSnapshotV6 | undefined;
  private readonly branches = new Map<string, ProjectBranch>();
  readonly projects: TreeList<PluginCatalogProject>;
  selection: Batch | undefined;
  result: BatchResult | undefined;

  constructor(private readonly catalog: PluginCatalog, private readonly changed: () => void) {
    this.projects = this.list((signal) => catalog.projects.list({ signal }));
  }

  get signal(): AbortSignal { return this.lifetime.signal; }

  dispose(): void { this.lifetime.abort(); }

  private isDisposed(): boolean { return this.signal.aborted; }

  private list<Row>(read: (signal: AbortSignal) => Promise<readonly Row[]>): TreeList<Row> {
    const { signal } = this.lifetime;
    return new TreeList(() => read(signal), signal, this.changed);
  }

  project(projectId: string): ProjectBranch {
    let branch = this.branches.get(projectId);
    if (branch === undefined) {
      branch = { expanded: false, children: new Map(), workspaces: this.list((signal) => this.catalog.workspaces.list(projectId, { signal })) };
      this.branches.set(projectId, branch);
    }
    return branch;
  }

  workspace(target: PluginWorkspaceSelection): WorkspaceBranch {
    const { children } = this.project(target.projectId);
    let branch = children.get(target.workspaceId);
    if (branch === undefined) {
      branch = { target, expanded: false, archived: false, savingPins: new Set(), sessions: this.list((signal) => this.catalog.sessions.list(target, { signal })) };
      children.set(target.workspaceId, branch);
    }
    return branch;
  }

  reveal(next: PluginStateSnapshotV6, openingWorkspace?: PluginWorkspaceSelection): void {
    const previous = this.previous;
    this.previous = next;
    const projectId = next.selectedProject?.id;
    const workspaceId = next.selectedWorkspace?.id;
    const session = next.selectedSession;
    if (projectId === undefined || (previous?.selectedProject?.id === projectId
      && previous.selectedWorkspace?.id === workspaceId && previous.selectedSession?.id === session?.id
      && previous.selectedSession?.archived === session?.archived)) return;

    const project = this.project(projectId);
    project.expanded = true;
    void this.loadProject(project);
    if (workspaceId === undefined || (openingWorkspace?.projectId === projectId && openingWorkspace.workspaceId === workspaceId)) return;
    const workspace = this.workspace({ projectId, workspaceId });
    workspace.expanded = true;
    // Preserve the filter while operating on checked rows; a successful archive can update host selection.
    if (session !== undefined && this.selection?.workspace !== workspace) workspace.archived = session.archived;
    void workspace.sessions.load(session !== undefined && workspace.sessions.rows?.some((row) => row.id === session.id && row.archived === session.archived) === false);
  }

  async loadProject(branch: ProjectBranch): Promise<void> {
    await branch.workspaces.load();
    if (!branch.expanded || this.isDisposed()) return;
    for (const { id } of branch.workspaces.rows ?? []) {
      const workspace = branch.children.get(id);
      if (workspace?.expanded === true) void workspace.sessions.load();
    }
  }

  *visibleWorkspacesWithSessions(): Iterable<PluginCatalogWorkspace> {
    for (const project of this.projects.rows ?? []) {
      const branch = this.project(project.id);
      if (!branch.expanded) continue;
      for (const workspace of branch.workspaces.rows ?? []) {
        const child = branch.children.get(workspace.id);
        if (child?.expanded === true && child.sessions.rows?.some((row) => row.archived === child.archived) === true) yield workspace;
      }
    }
  }

  invalidateSessions(sessionId?: string): void {
    for (const project of this.branches.values()) {
      for (const workspace of project.children.values()) {
        const list = workspace.sessions;
        if (sessionId !== undefined && list.pending === undefined && list.rows?.some(({ id }) => id === sessionId) === false) continue;
        list.invalidate();
        if (project.expanded && workspace.expanded) void list.load();
      }
    }
  }

  async refresh(): Promise<void> {
    // Collapsed branches read again when reopened.
    for (const { workspaces, children } of this.branches.values()) {
      workspaces.invalidate();
      for (const { sessions } of children.values()) sessions.invalidate();
    }
    await this.projects.load(true);
    await Promise.all((this.projects.rows ?? []).map(async ({ id }) => {
      const branch = this.project(id);
      if (!branch.expanded) return;
      await branch.workspaces.load(true);
      await Promise.all((branch.workspaces.rows ?? []).map(async ({ id: workspaceId }) => {
        const workspace = this.workspace({ projectId: id, workspaceId });
        if (workspace.expanded) await workspace.sessions.load(true);
      }));
    }));
    const batch = this.selection;
    if (batch !== undefined) {
      const { projectId, workspaceId } = batch.workspace.target;
      if (this.projects.rows?.some((row) => row.id === projectId) === false
        || this.project(projectId).workspaces.rows?.some((row) => row.id === workspaceId) === false) this.selection = undefined;
      else this.prune(batch);
      this.changed();
    }
  }

  private prune(batch: Batch): void {
    const rows = batch.workspace.sessions.rows;
    if (rows === undefined) return;
    const eligible = new Set(rows.filter((row) => canUpdate(row, batch.workspace.archived)).map(({ id }) => id));
    for (const id of batch.checked) if (!eligible.has(id)) batch.checked.delete(id);
  }

  startSelection(workspace: WorkspaceBranch): void {
    this.selection = { workspace, checked: new Set(), saving: false };
    this.result = undefined;
  }

  async updateChecked(service: Pick<PluginSessionsV6, "machineId" | "archive" | "restore">, changedMessage: string): Promise<void> {
    const batch = this.selection;
    const { signal } = this.lifetime;
    if (batch === undefined || batch.saving || batch.checked.size === 0 || this.isDisposed() || service.machineId !== this.catalog.machineId) return;
    const { workspace, checked } = batch;
    const { archived, target } = workspace;
    batch.saving = true;
    this.result = undefined;
    this.changed();
    let updated = 0;
    let failed = 0;
    let firstError: string | undefined;
    // A refresh can prune `checked` meanwhile; still account for every submitted row.
    for (const sessionId of [...checked]) {
      if (this.isDisposed()) return;
      try {
        const sessionTarget = { ...target, sessionId };
        const current = await this.catalog.sessions.get(sessionTarget, { signal });
        if (this.isDisposed()) return;
        if (!canUpdate(current, archived)) throw new Error(changedMessage);
        if (archived) await service.restore(sessionTarget, { signal });
        else await service.archive(sessionTarget, { signal });
        checked.delete(sessionId);
        updated += 1;
      } catch (error) {
        failed += 1;
        firstError ??= errorText(error);
      }
    }
    if (this.isDisposed()) return;
    await workspace.sessions.load(true);
    if (this.isDisposed()) return;
    this.prune(batch);
    batch.saving = false;
    this.result = { archived, updated, failed, firstError };
    this.changed();
  }
}

export function workspaceSessionRows(sessions: readonly PluginSessionSnapshot[], archived: boolean, pins: readonly string[] | undefined): PluginSessionSnapshot[] {
  const rows = sessions.filter((row) => row.archived === archived);
  if (archived) return rows;
  const pinOrder = new Map(pins?.map((id, index) => [id, index]));
  const rank = (id: string) => pinOrder.get(id) ?? Number.MAX_SAFE_INTEGER;
  // New sessions can be hosted before a transcript exists, so they have no file mtime yet.
  const recent = (row: PluginSessionSnapshot) => Date.parse(row.modified ?? row.created ?? "") || 0;
  return rows.sort((a, b) => rank(a.id) - rank(b.id) || recent(b) - recent(a));
}

export function canUpdate(session: PluginSessionSnapshot, archived: boolean): boolean {
  return session.archived === archived && session.runtime !== "busy";
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

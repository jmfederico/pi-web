import type { PluginBrowserSessionList, PluginCatalog, PluginCatalogChange, PluginCatalogProject, PluginCatalogWorkspace, PluginSessionSnapshot, PluginSessionsV6, PluginStateSnapshotV6, PluginWorkspaceSelection } from "@jmfederico/pi-web/plugin-api";
import { revealAgentParents, sessionHierarchy, visibleSessions } from "../sessionHierarchy.js";

interface ListOptions<Row> {
  readonly visible?: () => boolean;
  readonly received?: (rows: readonly Row[]) => void;
}

export class TreeList<Row> {
  rows: readonly Row[] | undefined;
  error: string | undefined;
  pending: Promise<void> | undefined;
  private stale = true;

  constructor(
    private readonly read: () => Promise<readonly Row[]>,
    private readonly signal: AbortSignal,
    private readonly changed: () => void,
    private readonly options: ListOptions<Row> = {},
  ) {}

  invalidate(): void { this.stale = true; }

  // A reopen can join an existing read. Explicit Refresh must include changes up to the click.
  reopen(): Promise<void> { return this.load(this.pending === undefined); }

  load(refresh = false): Promise<void> {
    if (refresh) this.invalidate();
    if (this.pending !== undefined) return this.pending;
    if (this.signal.aborted || !this.stale) return Promise.resolve();
    this.pending = this.readUntilFresh();
    this.changed();
    return this.pending;
  }

  private async startRead(): Promise<readonly Row[]> {
    this.stale = false;
    return this.read();
  }

  private async readUntilFresh(): Promise<void> {
    this.error = undefined;
    do {
      try {
        const rows = await this.startRead();
        if (!this.stale && !this.signal.aborted) this.rows = rows;
      } catch (error) {
        if (!this.stale && !this.signal.aborted) this.error = errorText(error);
      }
      // Never publish superseded rows or errors. A hidden branch can wait until it reopens.
    } while (this.stale && !this.signal.aborted && this.options.visible?.() !== false);
    this.pending = undefined;
    if (this.signal.aborted) return;
    if (!this.stale && this.error === undefined && this.rows !== undefined) this.options.received?.(this.rows);
    this.changed();
  }
}

export interface ProjectBranch {
  readonly workspaces: TreeList<PluginCatalogWorkspace>;
  readonly children: Map<string, WorkspaceBranch>;
  expanded: boolean;
}

class WorkspaceSessions extends TreeList<PluginSessionSnapshot> {
  readonly expandedAgents = new Set<string>();
}

export interface WorkspaceBranch {
  readonly target: PluginWorkspaceSelection;
  readonly current: WorkspaceSessions;
  readonly archive: WorkspaceSessions;
  readonly sessions: WorkspaceSessions;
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
  private pendingReveal: { list: WorkspaceSessions; id: string } | undefined;
  private readonly branches = new Map<string, ProjectBranch>();
  readonly projects: TreeList<PluginCatalogProject>;
  selection: Batch | undefined;
  result: BatchResult | undefined;

  constructor(private readonly catalog: PluginCatalog, private readonly changed: () => void) {
    this.projects = this.list((signal) => catalog.projects.list({ signal }), {
      received: (rows) => { this.retainBranches(this.branches, rows); },
    });
  }

  get signal(): AbortSignal { return this.lifetime.signal; }

  dispose(): void { this.lifetime.abort(); }

  private isDisposed(): boolean { return this.signal.aborted; }

  private list<Row>(read: (signal: AbortSignal) => Promise<readonly Row[]>, options?: ListOptions<Row>): TreeList<Row> {
    const { signal } = this.lifetime;
    return new TreeList(() => read(signal), signal, this.changed, options);
  }

  private retainBranches<Branch>(branches: Map<string, Branch>, rows: readonly { id: string }[]): void {
    const present = new Set(rows.map(({ id }) => id));
    for (const id of branches.keys()) if (!present.has(id)) branches.delete(id);
    const selected = this.selection?.workspace;
    if (selected === undefined) return;
    const { projectId, workspaceId } = selected.target;
    if (this.branches.get(projectId)?.children.get(workspaceId) !== selected) this.selection = undefined;
  }

  project(projectId: string): ProjectBranch {
    let branch = this.branches.get(projectId);
    if (branch === undefined) {
      const children = new Map<string, WorkspaceBranch>();
      branch = {
        expanded: false, children,
        workspaces: this.list((signal) => this.catalog.workspaces.list(projectId, { signal }), {
          visible: () => branch?.expanded === true,
          received: (rows) => { this.retainBranches(children, rows); },
        }),
      };
      this.branches.set(projectId, branch);
    }
    return branch;
  }

  workspace(target: PluginWorkspaceSelection): WorkspaceBranch {
    const project = this.project(target.projectId);
    let branch = project.children.get(target.workspaceId);
    if (branch === undefined) {
      const view = (archived: boolean) => new WorkspaceSessions(
        () => this.catalog.sessions.list(target, { signal: this.signal, archived }), this.signal, this.changed,
        {
          visible: () => project.expanded && branch?.expanded === true && branch.archived === archived,
          received: (rows) => {
            if (branch === undefined) return;
            const list = archived ? branch.archive : branch.current;
            const present = new Set(rows.map(({ id }) => id));
            for (const id of list.expandedAgents) if (!present.has(id)) list.expandedAgents.delete(id);
            if (this.pendingReveal?.list === list && branch.sessions === list) this.revealSession(list);
            const batch = this.selection;
            if (batch?.workspace === branch && branch.archived === archived) this.prune(batch);
          },
        },
      );
      branch = {
        target, expanded: false, archived: false, savingPins: new Set(),
        current: view(false), archive: view(true),
        get sessions() { return this.archived ? this.archive : this.current; },
      };
      project.children.set(target.workspaceId, branch);
    }
    return branch;
  }

  visibleSessionIds({ workspace, sessions }: PluginBrowserSessionList): readonly string[] {
    const project = this.branches.get(workspace.projectId);
    const branch = project?.children.get(workspace.workspaceId);
    // A new selection can be proposed before the first reveal. A deliberate
    // collapse of the selected workspace, however, hides all its candidates.
    if (this.previous?.selectedProject?.id === workspace.projectId && this.previous.selectedWorkspace?.id === workspace.workspaceId
      && (project?.expanded === false || branch?.expanded === false)) return [];
    const archived = branch?.archived ?? false;
    const { rows } = sessionHierarchy(sessions.filter((row) => row.archived === archived));
    return visibleSessions(rows, branch?.sessions.expandedAgents ?? new Set()).map(({ id }) => id);
  }

  showSessions(workspace: WorkspaceBranch, archived: boolean): Promise<void> {
    if (workspace.archived !== archived && this.pendingReveal?.list === workspace.sessions) this.pendingReveal = undefined;
    workspace.expanded = true;
    workspace.archived = archived;
    return workspace.sessions.reopen();
  }

  reveal(next: PluginStateSnapshotV6, loading?: () => boolean): void {
    const previous = this.previous;
    const projectId = next.selectedProject?.id;
    const workspaceId = next.selectedWorkspace?.id;
    const session = next.selectedSession;
    if (previous?.selectedProject?.id === projectId && previous?.selectedWorkspace?.id === workspaceId
      && previous?.selectedSession?.id === session?.id && previous?.selectedSession?.archived === session?.archived) return;

    this.pendingReveal = undefined;
    // A deep link may select the workspace one render before its session.
    // Open the project now, but don't guess which view to fetch.
    const waiting = workspaceId !== undefined && session === undefined && loading?.() === true;
    this.previous = waiting && next.selectedProject !== undefined ? { selectedProject: next.selectedProject } : next;
    if (projectId === undefined) return;
    const project = this.project(projectId);
    if (!project.expanded) void this.openProject(project);
    else if (!waiting && workspaceId !== undefined && project.workspaces.rows?.some((row) => row.id === workspaceId) === false) {
      void project.workspaces.reopen();
    }
    if (workspaceId === undefined || waiting) return;
    const workspace = this.workspace({ projectId, workspaceId });
    // Preserve the filter while operating on checked rows; a successful archive can update host selection.
    const archived = session !== undefined && this.selection?.workspace !== workspace ? session.archived : workspace.archived;
    if (!workspace.expanded || workspace.archived !== archived) void this.showSessions(workspace, archived);
    else if (session?.archived === archived && workspace.sessions.rows?.some((row) => row.id === session.id) === false) {
      void workspace.sessions.reopen();
    }
    if (session?.archived === archived) {
      this.pendingReveal = { list: workspace.sessions, id: session.id };
      if (workspace.sessions.pending === undefined) this.revealSession(workspace.sessions);
    }
  }

  private revealSession(list: WorkspaceSessions): void {
    const target = this.pendingReveal;
    if (target?.list !== list || list.rows === undefined || !list.rows.some((row) => row.id === target.id)) return;
    this.pendingReveal = undefined;
    revealAgentParents(sessionHierarchy(list.rows).rows, target.id, list.expandedAgents);
  }

  openProject(branch: ProjectBranch): Promise<void> {
    branch.expanded = true;
    for (const child of branch.children.values()) {
      if (child.expanded && child.sessions.pending === undefined) child.sessions.invalidate();
    }
    return this.loadExpandedWorkspaces(branch);
  }

  private async loadExpandedWorkspaces(branch: ProjectBranch): Promise<void> {
    await branch.workspaces.reopen();
    if (!branch.expanded || this.isDisposed()) return;
    const reads: Promise<void>[] = [];
    for (const child of branch.children.values()) if (child.expanded) reads.push(child.sessions.load());
    await Promise.all(reads);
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

  invalidateSessions({ workspace: target, cwds, sessionId }: Extract<PluginCatalogChange, { kind: "sessions" }>): void {
    // The same directory can be registered under multiple project/workspace IDs.
    const targetPath = target === undefined ? undefined : this.branches.get(target.projectId)?.workspaces.rows?.find(({ id }) => id === target.workspaceId)?.path;
    const paths = cwds ?? (targetPath === undefined ? undefined : [targetPath]);
    const candidates: WorkspaceBranch[] = [];
    for (const project of this.branches.values()) {
      for (const workspace of project.children.values()) {
        if (paths !== undefined) {
          const path = project.workspaces.rows?.find(({ id }) => id === workspace.target.workspaceId)?.path;
          if (path !== undefined && !paths.includes(path)) continue;
        }
        candidates.push(workspace);
      }
    }
    // An ID alone can be a rename in a known branch, or a restore into a list that lacks it.
    const known = sessionId === undefined || paths !== undefined || target !== undefined ? [] : candidates.filter((workspace) =>
      [workspace.current, workspace.archive].some((list) => list.rows?.some(({ id }) => id === sessionId) === true));
    for (const workspace of known.length > 0 ? known : candidates) {
      workspace.current.invalidate();
      workspace.archive.invalidate();
      // Bulk writes announce each result; updateChecked reads once after the batch settles.
      if (this.selection?.workspace === workspace && this.selection.saving) continue;
      if (workspace.expanded && this.project(workspace.target.projectId).expanded) void workspace.sessions.load();
    }
  }

  async refreshTopology(projectId?: string): Promise<void> {
    const reads = projectId === undefined ? [this.projects.load(true)] : [];
    for (const [id, project] of this.branches) {
      if (projectId !== undefined && id !== projectId) continue;
      // workspaces.changed also announces lifecycle mutations from other clients.
      if (projectId !== undefined) {
        const paths = project.workspaces.rows?.map(({ path }) => path);
        this.invalidateSessions({ kind: "sessions", ...(paths === undefined ? {} : { cwds: paths }) });
      }
      project.workspaces.invalidate();
      if (project.expanded) reads.push(project.workspaces.load());
    }
    await Promise.all(reads);
  }

  async refresh(): Promise<void> {
    const reads = [this.refreshTopology()];
    for (const project of this.branches.values()) {
      for (const workspace of project.children.values()) {
        workspace.current.invalidate();
        workspace.archive.invalidate();
        if (project.expanded && workspace.expanded) reads.push(workspace.sessions.load());
      }
    }
    await Promise.all(reads);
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
    batch.saving = false;
    this.result = { archived, updated, failed, firstError };
    this.changed();
  }
}

export function workspaceSessionTree(sessions: readonly PluginSessionSnapshot[], archived: boolean, pins: readonly string[] | undefined) {
  const rows = sessions.filter((row) => row.archived === archived);
  if (archived) return sessionHierarchy(rows);
  // New sessions can be hosted before a transcript exists, so they have no file mtime yet.
  const recent = (row: PluginSessionSnapshot) => Date.parse(row.modified ?? row.created ?? "") || 0;
  return sessionHierarchy(rows.sort((a, b) => recent(b) - recent(a)), pins);
}

export function canUpdate(session: PluginSessionSnapshot, archived: boolean): boolean {
  return session.archived === archived && session.runtime !== "busy";
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

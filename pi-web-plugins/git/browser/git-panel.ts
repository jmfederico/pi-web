import type {
  FileIconsCapability,
  HtmlTemplateTag,
  PluginLocalization,
  JsonValue,
  PluginActionV6,
  PluginContributionsV6,
  PluginRuntimeContextV6,
  SvgTemplateTag,
  StylesheetIntegrationCapabilityV1,
  Workspace,
  WorkspacePanelContextV6,
  WorkspacePanelContributionV6,
} from "@jmfederico/pi-web/plugin-api";
import {
  GIT_DIFF_OPERATION,
  GIT_STATUS_OPERATION,
  parseGitDiffResponse,
  parseGitStatusResponse,
  type GitDiffResponse,
  type GitFileState,
  type GitStatusFile,
  type GitStatusResponse,
} from "./git-contract.js";
import { defineGitFileIconElement } from "./gitFileIcon.js";
import { buildGitFileList, type GitFileListModel, type GitFileListSubmoduleFile, type GitFileListSubmoduleGroup } from "./gitFileList.js";
import { buildGitFileTree, collectGitFileTreeDirectoryPaths, type GitFileTreeNode } from "./gitFileTree.js";
import { readGitFileView, writeGitFileView, type GitFileView } from "./gitFileViewPreference.js";
import { createGitDiffRoute, type GitDiffRoute } from "./gitRoute.js";
import { parseUnifiedDiff, type UnifiedDiffLine, type UnifiedDiffTextSpan } from "./unifiedDiff.js";

import definitions from "./git.messages.js";

const GIT_PANEL_LOCAL_ID = "workspace.git";
const GIT_POLL_INTERVAL_MS = 8_000;
// Keep navigation state for a few recent workspaces; heavy diff views are
// released as soon as another machine/workspace becomes active.
const GIT_WORKSPACE_STATE_LIMIT = 8;
const activityElementTag = "pi-web-git-panel-activity";

interface GitWorkspaceUiState {
  context: WorkspacePanelContextV6;
  retained: boolean;
  routeInitialized: boolean;
  status: GitStatusResponse | undefined;
  statusLoading: boolean;
  stale: boolean;
  selectedDiffPath: string | undefined;
  selectedDiff: GitDiffView | undefined;
  selectedStagedDiff: GitDiffView | undefined;
  diffLoading: boolean;
  error: "backendUnavailable" | "requestFailed" | undefined;
  expandedDirectories: Set<string>;
  statusRequest: Promise<void> | undefined;
  diffRequestSequence: number;
  viewStateCache: GitViewStateCache | undefined;
}

interface GitDiffView {
  readonly response: GitDiffResponse;
  lines: UnifiedDiffLine[] | undefined;
}

interface GitViewState {
  readonly nodes: readonly GitFileTreeNode[];
  readonly listModel: GitFileListModel;
  readonly expandablePaths: readonly string[];
}

interface GitViewStateCache {
  readonly status: GitStatusResponse | undefined;
  readonly view: GitFileView;
  readonly viewState: GitViewState;
}

const EMPTY_LIST_MODEL: GitFileListModel = { submodules: [], files: [] };
const EMPTY_VIEW_STATE: GitViewState = { nodes: [], listModel: EMPTY_LIST_MODEL, expandablePaths: [] };

export function createGitBrowserContributions(
  sourcePluginId: string,
  runtimePluginId: string,
  html: HtmlTemplateTag,
  svg: SvgTemplateTag,
  stylesheetIntegration: () => StylesheetIntegrationCapabilityV1 | undefined,
  localization: PluginLocalization,
  fileIcons: () => FileIconsCapability | undefined,
): PluginContributionsV6 {
  const panelId = `${runtimePluginId}:${GIT_PANEL_LOCAL_ID}`;
  const controller = new GitUiController(sourcePluginId, createGitDiffRoute(panelId), localization, fileIcons);
  defineGitFileIconElement();
  defineGitPanelActivityElement();
  return {
    actions: createGitActions(panelId, controller),
    workspacePanels: [createGitPanel(html, svg, controller, stylesheetIntegration)],
  };
}

class GitUiController {
  readonly messages;

  private readonly states = new Map<string, GitWorkspaceUiState>();
  private activeWorkspaceKey: string | undefined;
  private connectedWorkspaceKey: string | undefined;
  private routeNavigationPending = true;
  private view: GitFileView = readGitFileView();

  constructor(
    private readonly sourcePluginId: string,
    private readonly route: GitDiffRoute,
    readonly localization: PluginLocalization,
    private readonly getFileIcons: () => FileIconsCapability | undefined,
  ) {
    this.messages = localization.registerMessages("panel", definitions);
  }

  get fileIcons(): FileIconsCapability | undefined { return this.getFileIcons(); }

  canInspectWorkspace(workspace: Workspace | undefined): boolean {
    return workspace !== undefined &&
      (workspace.provider === undefined || workspace.provider.pluginId === this.sourcePluginId);
  }

  state(context: WorkspacePanelContextV6): GitWorkspaceUiState {
    return this.stateFor(context);
  }

  connect(context: WorkspacePanelContextV6): void {
    const key = workspaceContextKey(context);
    const changedWorkspace = this.activeWorkspaceKey !== key;
    if (changedWorkspace) this.releaseInactiveDiff();
    const state = this.stateFor(context);
    this.activeWorkspaceKey = key;
    this.connectedWorkspaceKey = key;
    this.synchronizeRoute(state, changedWorkspace);
    if (state.status === undefined && state.statusRequest === undefined) void this.refresh(context);
    else if (state.selectedDiffPath !== undefined && (state.selectedDiff === undefined || state.selectedStagedDiff === undefined) && !state.diffLoading) {
      if (state.status?.files.some((file) => file.path === state.selectedDiffPath) === true) void this.refreshDiff(state, state.selectedDiffPath, context);
      else this.clearSelection(state, true);
    }
  }

  disconnect(context: WorkspacePanelContextV6): void {
    if (this.connectedWorkspaceKey === workspaceContextKey(context)) this.connectedWorkspaceKey = undefined;
  }

  handlePopState(context: WorkspacePanelContextV6): void {
    this.routeNavigationPending = true;
    if (!this.route.matches(context)) return;
    this.connect(context);
    this.requestRender(this.stateFor(context));
  }

  poll(context: WorkspacePanelContextV6): void {
    void this.refresh(context, true);
  }

  pendingRefresh(context: WorkspacePanelContextV6): Promise<void> | undefined {
    return this.states.get(workspaceContextKey(context))?.statusRequest;
  }

  invalidate(context: WorkspacePanelContextV6): Promise<void> {
    if (!this.canInspectWorkspace(context.workspace)) return Promise.resolve();
    const state = this.stateFor(context);
    state.stale = state.status !== undefined;
    this.requestRender(state);
    return this.refresh(context);
  }

  refresh(context: WorkspacePanelContextV6, background = false): Promise<void> {
    const state = this.stateFor(context);
    if (state.statusRequest !== undefined) {
      if (!background && !state.statusLoading) {
        state.statusLoading = true;
        this.requestRender(state);
      }
      return state.statusRequest;
    }
    const previousStatus = state.status;
    const previousError = state.error;
    const previousStale = state.stale;
    const previousPath = state.selectedDiffPath;
    const showLoading = !background || state.status === undefined;
    if (showLoading) {
      state.statusLoading = true;
      this.requestRender(state);
    }

    const request = requestGitBackend(context, GIT_STATUS_OPERATION, null)
      .then(parseGitStatusResponse)
      .then(async (status) => {
        if (!state.retained) return;
        state.status = state.status?.hash === status.hash ? state.status : status;
        state.stale = false;
        const path = state.selectedDiffPath;
        if (path !== undefined && status.files.some((file) => file.path === path)
          && this.connectedWorkspaceKey === workspaceContextKey(context)) {
          // Let the diff result resolve errors without briefly clearing a persistent failure.
          await this.refreshDiff(state, path, context, background);
        } else {
          state.error = undefined;
          if (path !== undefined && !status.files.some((file) => file.path === path)) this.clearSelection(state, true);
        }
      })
      .catch((error: unknown) => {
        if (state.retained) state.error = gitError(error);
      })
      .finally(() => {
        if (state.statusRequest !== request) return;
        state.statusRequest = undefined;
        const wasLoading = state.statusLoading;
        state.statusLoading = false;
        if (wasLoading || previousStatus !== state.status || previousError !== state.error
          || previousStale !== state.stale || previousPath !== state.selectedDiffPath) this.requestRender(state);
      });
    state.statusRequest = request;
    return request;
  }

  selectDiff(context: WorkspacePanelContextV6, path: string): void {
    const state = this.stateFor(context);
    state.selectedDiffPath = path;
    state.selectedDiff = undefined;
    state.selectedStagedDiff = undefined;
    state.diffLoading = true;
    state.error = undefined;
    if (this.route.matches(context)) this.route.write(path);
    this.requestRender(state);
    void this.refreshDiff(state, path, context);
  }

  setView(context: WorkspacePanelContextV6, view: GitFileView): void {
    if (this.view === view) return;
    this.view = view;
    writeGitFileView(view);
    for (const state of this.states.values()) {
      state.expandedDirectories = new Set();
      state.viewStateCache = undefined;
    }
    this.requestRender(this.stateFor(context));
  }

  currentView(): GitFileView {
    return this.view;
  }

  viewState(state: GitWorkspaceUiState): GitViewState {
    const cached = state.viewStateCache;
    if (cached !== undefined && cached.status === state.status && cached.view === this.view) return cached.viewState;
    const viewState = buildViewState(state.status, this.view);
    state.viewStateCache = { status: state.status, view: this.view, viewState };
    return viewState;
  }

  toggleDirectory(context: WorkspacePanelContextV6, path: string): void {
    const state = this.stateFor(context);
    const next = new Set(state.expandedDirectories);
    if (next.has(path)) next.delete(path);
    else next.add(path);
    state.expandedDirectories = next;
    this.requestRender(state);
  }

  toggleExpandAll(context: WorkspacePanelContextV6, paths: readonly string[], collapse: boolean): void {
    const state = this.stateFor(context);
    state.expandedDirectories = collapse ? new Set() : new Set(paths);
    this.requestRender(state);
  }

  private stateFor(context: WorkspacePanelContextV6): GitWorkspaceUiState {
    const key = workspaceContextKey(context);
    const existing = this.states.get(key);
    if (existing !== undefined) {
      existing.context = context;
      this.states.delete(key);
      this.states.set(key, existing);
      return existing;
    }
    this.evictOldestState();
    const created: GitWorkspaceUiState = {
      context,
      retained: true,
      routeInitialized: false,
      status: undefined,
      statusLoading: false,
      stale: false,
      selectedDiffPath: undefined,
      selectedDiff: undefined,
      selectedStagedDiff: undefined,
      diffLoading: false,
      error: undefined,
      expandedDirectories: new Set(),
      statusRequest: undefined,
      diffRequestSequence: 0,
      viewStateCache: undefined,
    };
    this.states.set(key, created);
    return created;
  }

  private releaseInactiveDiff(): void {
    if (this.activeWorkspaceKey === undefined) return;
    const state = this.states.get(this.activeWorkspaceKey);
    if (state === undefined) return;
    state.selectedDiff = undefined;
    state.selectedStagedDiff = undefined;
    state.diffLoading = false;
    state.diffRequestSequence += 1;
  }

  private evictOldestState(): void {
    if (this.states.size < GIT_WORKSPACE_STATE_LIMIT) return;
    const key = [...this.states.keys()].find((candidate) => candidate !== this.connectedWorkspaceKey) ?? this.states.keys().next().value;
    if (key === undefined) return;
    const state = this.states.get(key);
    if (state !== undefined) {
      state.retained = false;
      state.diffRequestSequence += 1;
    }
    this.states.delete(key);
  }

  private synchronizeRoute(state: GitWorkspaceUiState, changedWorkspace: boolean): void {
    if (!this.route.matches(state.context)) return;
    const routePath = this.route.read();
    if (this.routeNavigationPending || !state.routeInitialized || (!changedWorkspace && routePath !== state.selectedDiffPath)) {
      this.routeNavigationPending = false;
      state.routeInitialized = true;
      this.applyRouteSelection(state, routePath);
      this.route.write(routePath, { replace: true });
      return;
    }
    if (changedWorkspace) this.route.write(state.selectedDiffPath, { replace: true });
  }

  private applyRouteSelection(state: GitWorkspaceUiState, path: string | undefined): void {
    if (state.selectedDiffPath === path) return;
    state.selectedDiffPath = path;
    state.selectedDiff = undefined;
    state.selectedStagedDiff = undefined;
    state.diffLoading = false;
    state.diffRequestSequence += 1;
  }

  private clearSelection(state: GitWorkspaceUiState, replaceUrl: boolean): void {
    this.applyRouteSelection(state, undefined);
    if (replaceUrl && this.connectedWorkspaceKey === workspaceContextKey(state.context) && this.route.matches(state.context)) {
      this.route.write(undefined, { replace: true });
    }
  }

  private async refreshDiff(state: GitWorkspaceUiState, path: string, context: WorkspacePanelContextV6, background = false): Promise<void> {
    const sequence = state.diffRequestSequence + 1;
    state.diffRequestSequence = sequence;
    const previousDiff = state.selectedDiff;
    const previousStagedDiff = state.selectedStagedDiff;
    const previousError = state.error;
    const showLoading = !background || previousDiff === undefined || previousStagedDiff === undefined;
    if (showLoading) {
      state.diffLoading = true;
      this.requestRender(state);
    }
    try {
      const [selectedDiff, selectedStagedDiff] = await Promise.all([
        requestGitBackend(context, GIT_DIFF_OPERATION, { path }).then(parseGitDiffResponse),
        requestGitBackend(context, GIT_DIFF_OPERATION, { path, staged: true }).then(parseGitDiffResponse),
      ]);
      if (!state.retained || state.diffRequestSequence !== sequence || state.selectedDiffPath !== path) return;
      state.selectedDiff = createDiffView(selectedDiff, state.selectedDiff);
      state.selectedStagedDiff = createDiffView(selectedStagedDiff, state.selectedStagedDiff);
      state.error = undefined;
    } catch (error) {
      if (!state.retained || state.diffRequestSequence !== sequence || state.selectedDiffPath !== path) return;
      state.error = gitError(error);
    } finally {
      if (state.retained && state.diffRequestSequence === sequence && state.selectedDiffPath === path) {
        const wasLoading = state.diffLoading;
        state.diffLoading = false;
        if (wasLoading || previousDiff !== state.selectedDiff || previousStagedDiff !== state.selectedStagedDiff
          || previousError !== state.error) this.requestRender(state);
      }
    }
  }

  private requestRender(state: GitWorkspaceUiState): void {
    if (state.retained) state.context.helpers.requestRender();
  }
}

function createGitActions(panelId: string, controller: GitUiController): PluginActionV6[] {
  const hasGitWorkspace = (context: PluginRuntimeContextV6): boolean => controller.canInspectWorkspace(context.state.selectedWorkspace);
  return [
    {
      id: "view.git",
      get title() { return controller.messages.t("goToGit"); },
      shortcutAliases: ["core:view.git"],
      get group() { return controller.messages.t("navigation"); },
      enabled: hasGitWorkspace,
      run: (context) => context.helpers.selection.selectWorkspaceTool(panelId),
    },
    {
      id: "workspace.refresh-git",
      get title() { return controller.messages.t("refreshGit"); },
      shortcutAliases: ["core:workspace.refresh-git"],
      get group() { return controller.messages.t("workspace"); },
      enabled: hasGitWorkspace,
      run: (context) => context.helpers.selection.refreshWorkspacePanels(panelId),
    },
  ];
}

function createGitPanel(
  html: HtmlTemplateTag,
  svg: SvgTemplateTag,
  controller: GitUiController,
  stylesheetIntegration: () => StylesheetIntegrationCapabilityV1 | undefined,
): WorkspacePanelContributionV6 {
  return {
    id: GIT_PANEL_LOCAL_ID,
    get title() { return controller.messages.t("git"); },
    icon: svg`
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <circle cx="6" cy="6" r="2"></circle>
        <circle cx="18" cy="6" r="2"></circle>
        <circle cx="12" cy="18" r="2"></circle>
        <path d="M8 6h6"></path>
        <path d="M6 8v2a6 6 0 0 0 6 6"></path>
        <path d="M18 8v2a6 6 0 0 1-6 6"></path>
      </svg>
    `,
    order: 20,
    visible: (context) => controller.canInspectWorkspace(context.workspace),
    onInvalidate: (context) => controller.invalidate(context),
    render: (context) => renderGitPanel(html, controller, context, stylesheetIntegration()),
  };
}

function requestGitBackend(context: WorkspacePanelContextV6, operation: string, input: JsonValue): Promise<JsonValue> {
  const { projectId, id: workspaceId } = context.workspace;
  const peer = context.helpers.machine.backend?.forScope({ kind: "workspace", projectId, workspaceId });
  if (peer?.request === undefined) return Promise.reject(new GitBackendUnavailableError());
  return peer.request(operation, input);
}

function renderGitPanel(html: HtmlTemplateTag, controller: GitUiController, context: WorkspacePanelContextV6, stylesheetIntegration: StylesheetIntegrationCapabilityV1 | undefined) {
  const state = controller.state(context);
  const viewState = controller.viewState(state);
  return html`
    <section class="git-panel">
      <style data-git-styles .textContent=${gitPanelStyles}></style>
      <pi-web-git-panel-activity .fileIcons=${controller.fileIcons} .stylesheetIntegration=${stylesheetIntegration} .localization=${controller.localization} .controller=${controller} .context=${context}></pi-web-git-panel-activity>
      <section class="ui-toolbar git-toolbar">
        <strong>${controller.messages.t("git")}</strong>
        ${state.stale ? html`<span class="git-stale">${controller.messages.t("stale")}</span>` : null}
        <div class="ui-toolbar-group git-toolbar-actions">
          ${viewState.expandablePaths.length === 0 ? null : renderExpandCollapseAll(html, controller, context, state, viewState.expandablePaths)}
          ${renderViewToggle(html, controller, context)}
          <button type="button" class="ui-button" ?disabled=${state.statusLoading} @click=${() => { void controller.refresh(context); }}>${controller.messages.t("refresh")}</button>
        </div>
      </section>
      ${state.error === undefined ? null : html`<div class="git-error" role="alert">${controller.messages.t(state.error)}</div>`}
      <section class="git-split">
        <div class="ui-file-list git-file-list">${renderFileList(html, controller, context, state, viewState)}</div>
        <div class="git-viewer">${renderDiffViewer(html, state, controller)}</div>
      </section>
    </section>
  `;
}

function renderViewToggle(html: HtmlTemplateTag, controller: GitUiController, context: WorkspacePanelContextV6) {
  return html`
    <div class="ui-toolbar-group" role="group" aria-label=${controller.messages.t("changedFilesView")}>
      ${renderViewToggleButton(html, controller, context, "list", controller.messages.t("list"))}
      ${renderViewToggleButton(html, controller, context, "tree", controller.messages.t("tree"))}
    </div>
  `;
}

function renderViewToggleButton(html: HtmlTemplateTag, controller: GitUiController, context: WorkspacePanelContextV6, view: GitFileView, label: string) {
  const active = controller.currentView() === view;
  return html`<button type="button" class="ui-button" aria-pressed=${String(active)} @click=${() => { controller.setView(context, view); }}>${label}</button>`;
}

function renderExpandCollapseAll(
  html: HtmlTemplateTag,
  controller: GitUiController,
  context: WorkspacePanelContextV6,
  state: GitWorkspaceUiState,
  expandablePaths: readonly string[],
) {
  const allExpanded = expandablePaths.every((path) => state.expandedDirectories.has(path));
  return html`<button type="button" class="ui-button" @click=${() => { controller.toggleExpandAll(context, expandablePaths, allExpanded); }}>${controller.messages.t(allExpanded ? "collapseAll" : "expandAll")}</button>`;
}

function renderFileList(
  html: HtmlTemplateTag,
  controller: GitUiController,
  context: WorkspacePanelContextV6,
  state: GitWorkspaceUiState,
  viewState: GitViewState,
) {
  const status = state.status;
  if (status === undefined) return html`<p class="git-muted">${controller.messages.t(state.error === undefined ? "loadingStatus" : "statusUnavailable")}</p>`;
  if (!status.isGitRepo) return html`<p class="git-muted">${controller.messages.t("notRepository")}</p>`;
  const summary = html`<p class="git-summary">${gitSummary(html, status, controller)}</p>`;
  if (status.files.length === 0) return html`${summary}<p class="git-muted">${controller.messages.t("noChanges")}</p>`;
  const body = controller.currentView() === "tree"
    ? viewState.nodes.map((node) => renderTreeNode(html, controller, context, state, node, 0))
    : renderListBody(html, controller, context, state, viewState.listModel);
  return html`${summary}${body}`;
}

function renderListBody(
  html: HtmlTemplateTag,
  controller: GitUiController,
  context: WorkspacePanelContextV6,
  state: GitWorkspaceUiState,
  model: GitFileListModel,
) {
  return html`
    ${model.submodules.map((group) => renderSubmoduleGroup(html, controller, context, state, group))}
    ${model.files.map((file) => renderFileRow(html, controller, context, state, file))}
  `;
}

function renderSubmoduleGroup(
  html: HtmlTemplateTag,
  controller: GitUiController,
  context: WorkspacePanelContextV6,
  state: GitWorkspaceUiState,
  group: GitFileListSubmoduleGroup,
) {
  const expanded = state.expandedDirectories.has(group.path);
  return html`
    <button type="button" class="ui-button ui-file-row" style="--depth:0" title=${group.path} aria-expanded=${String(expanded)} @click=${() => { controller.toggleDirectory(context, group.path); }}>
      <span class="ui-file-leading" aria-hidden="true">${expanded ? "▾" : "▸"}</span>
      <span class="ui-file-label"><bdi dir="ltr">${group.name}</bdi>${submoduleBadge(html, controller)}</span>
    </button>
    ${expanded ? html`
      ${group.pointer === undefined ? null : renderSelectableRow(html, controller, context, state, group.path, group.pointer.name, group.pointer.file, 1)}
      ${group.files.map((entry) => renderSubmoduleFileRow(html, controller, context, state, entry))}
    ` : null}
  `;
}

function renderSubmoduleFileRow(
  html: HtmlTemplateTag,
  controller: GitUiController,
  context: WorkspacePanelContextV6,
  state: GitWorkspaceUiState,
  entry: GitFileListSubmoduleFile,
) {
  return renderSelectableRow(html, controller, context, state, entry.path, entry.relativePath, entry.file, 1);
}

function renderTreeNode(
  html: HtmlTemplateTag,
  controller: GitUiController,
  context: WorkspacePanelContextV6,
  state: GitWorkspaceUiState,
  node: GitFileTreeNode,
  depth: number,
): ReturnType<HtmlTemplateTag> {
  if (node.kind === "directory") {
    const expanded = state.expandedDirectories.has(node.path);
    return html`
      <button type="button" class="ui-button ui-file-row" style=${`--depth:${String(depth)}`} title=${node.path} aria-expanded=${String(expanded)} @click=${() => { controller.toggleDirectory(context, node.path); }}>
        <span class="ui-file-leading" aria-hidden="true">${expanded ? "▾" : "▸"}</span>
        <span class="ui-file-label"><bdi dir="ltr">${node.name}</bdi>${node.isSubmodule === true ? submoduleBadge(html, controller) : null}</span>
      </button>
      ${expanded ? node.children.map((child) => renderTreeNode(html, controller, context, state, child, depth + 1)) : null}
    `;
  }
  return renderSelectableRow(html, controller, context, state, node.path, node.name, node.file, depth);
}

function renderFileRow(
  html: HtmlTemplateTag,
  controller: GitUiController,
  context: WorkspacePanelContextV6,
  state: GitWorkspaceUiState,
  file: GitStatusFile,
) {
  return renderSelectableRow(html, controller, context, state, file.path, file.path, file, 0);
}

function renderSelectableRow(
  html: HtmlTemplateTag,
  controller: GitUiController,
  context: WorkspacePanelContextV6,
  state: GitWorkspaceUiState,
  path: string,
  label: string,
  file: GitStatusFile,
  depth: number,
) {
  const selected = state.selectedDiffPath === path;
  const status = file.index === "conflicted" || file.workingTree === "conflicted"
    ? "conflicted" : file.workingTree !== "unmodified" ? file.workingTree : file.index;
  const description = controller.messages.t("fileState", { state: status });
  const staged = file.index !== "unmodified";
  const unstaged = file.workingTree !== "unmodified";
  const staging = status === "conflicted" || status === "untracked" || status === "ignored"
    ? undefined : staged && unstaged ? "bothChanges" : staged ? "stagedChanges" : "unstagedChanges";
  return html`
    <button type="button" class=${selected ? "ui-button ui-file-row selected" : "ui-button ui-file-row"} data-git-state=${status} style=${`--depth:${String(depth)}`} title=${path} aria-current=${selected ? "page" : "false"} @click=${() => { controller.selectDiff(context, path); }}>
      <span class="ui-file-leading" aria-hidden="true"><pi-web-git-file-icon .url=${controller.fileIcons?.resolveIcon(file.path)}></pi-web-git-file-icon></span>
      <span class="ui-file-label"><bdi dir="ltr">${label}</bdi></span>
      <span class="git-file-details">
      ${staging === undefined ? null : html`<span class="git-staging" title=${controller.messages.t("stagingDetail", {
        index: controller.messages.t("fileState", { state: file.index }),
        workingTree: controller.messages.t("fileState", { state: file.workingTree }),
      })}>${controller.messages.t(staging)}</span>`}
      <span class="ui-file-meta git-status" title=${description} aria-label=${description}>${status === "conflicted" ? description : stateLabel(status)}</span>
      </span>
    </button>
  `;
}

function renderDiffViewer(html: HtmlTemplateTag, state: GitWorkspaceUiState, controller: GitUiController) {
  if (state.selectedDiffPath === undefined) return html`<p class="git-muted">${controller.messages.t("selectFile")}</p>`;
  const unstaged = state.selectedDiff;
  const staged = state.selectedStagedDiff;
  if (unstaged === undefined || staged === undefined) return html`<p class="git-muted">${controller.messages.t("loadingDiff")}</p>`;
  const diffs = [staged, unstaged].filter((diff) => diff.response.diff !== "");
  if (diffs.length === 0) return html`<p class="git-muted">${controller.messages.t("noStagedDiff")}</p>`;
  return html`<div class=${diffs.length === 1 ? "git-diffs is-single" : "git-diffs"}>${diffs.map((diff) => renderDiffSection(html, diff, controller))}</div>`;
}

function renderDiffSection(html: HtmlTemplateTag, view: GitDiffView, controller: GitUiController) {
  const diff = view.response;
  const lines = view.lines ??= parseUnifiedDiff(diff.diff);
  return html`
    <section class="git-diff-section">
      <div class="git-viewer-header"><strong><bdi dir="ltr">${diff.path ?? controller.messages.t("diff")}</bdi></strong><small>${controller.messages.t("diffState", { staged: diff.staged ? "yes" : "no", truncated: diff.truncated ? "yes" : "no" })}</small></div>
      ${lines.length === 0 ? html`<p class="git-muted">${controller.messages.t("noDiff")}</p>` : html`
        <div class="git-diff-scroller">
          <div class="git-diff-grid" role="table" aria-label=${controller.messages.t("unifiedDiff")} dir="ltr">
            ${lines.map((line) => renderDiffLine(html, line, controller))}
          </div>
        </div>
      `}
    </section>
  `;
}

function renderDiffLine(html: HtmlTemplateTag, line: UnifiedDiffLine, controller: GitUiController) {
  return html`
    <div class="git-diff-line" role="row">
      <span class=${`git-diff-cell git-line-number ${line.kind}`} role="cell">${formatLineNumber(line.oldLineNumber, controller)}</span>
      <span class=${`git-diff-cell git-line-number ${line.kind}`} role="cell">${formatLineNumber(line.newLineNumber, controller)}</span>
      <span class=${`git-diff-cell git-prefix ${line.kind}`} role="cell">${line.prefix}</span>
      <span class=${`git-diff-cell git-content ${line.kind}`} role="cell">${renderDiffSpans(html, line.spans)}</span>
    </div>
  `;
}

function renderDiffSpans(html: HtmlTemplateTag, spans: UnifiedDiffTextSpan[]) {
  return spans.map((span) => html`<span class=${span.changed ? "inline-change" : ""}>${span.text}</span>`);
}

function buildViewState(status: GitStatusResponse | undefined, view: GitFileView): GitViewState {
  if (status === undefined || !status.isGitRepo || status.files.length === 0) return EMPTY_VIEW_STATE;
  if (view === "tree") {
    const nodes = buildGitFileTree(status.files, status.submodules);
    return { nodes, listModel: EMPTY_LIST_MODEL, expandablePaths: collectGitFileTreeDirectoryPaths(nodes) };
  }
  const listModel = buildGitFileList(status.files, status.submodules);
  return { nodes: [], listModel, expandablePaths: listModel.submodules.map((group) => group.path) };
}

function defineGitPanelActivityElement(): void {
  if (typeof customElements === "undefined" || typeof HTMLElement === "undefined" || customElements.get(activityElementTag) !== undefined) return;
  class GitPanelActivityElement extends HTMLElement {
    private controllerValue: GitUiController | undefined;
    private contextValue: WorkspacePanelContextV6 | undefined;
    private pollTimer: number | undefined;
    private pollGeneration = 0;
    private integration: StylesheetIntegrationCapabilityV1 | undefined;
    private releaseStyles: (() => void) | undefined;
    private localizationValue: PluginLocalization | undefined;
    private releaseLocalization: (() => void) | undefined;
    private icons: FileIconsCapability | undefined;
    private releaseIcons: (() => void) | undefined;

    set fileIcons(value: FileIconsCapability | undefined) {
      if (value === this.icons) return;
      this.releaseIcons?.();
      this.releaseIcons = undefined;
      this.icons = value;
      this.subscribeIcons();
    }

    private subscribeIcons(): void {
      if (!this.isConnected || this.releaseIcons !== undefined) return;
      this.releaseIcons = this.icons?.subscribe(() => this.contextValue?.helpers.requestRender());
    }

    set localization(value: PluginLocalization | undefined) {
      if (this.localizationValue === value) return;
      this.releaseLocalization?.();
      this.releaseLocalization = undefined;
      this.localizationValue = value;
      this.subscribeLocalization();
    }

    private subscribeLocalization(): void {
      if (!this.isConnected || this.releaseLocalization !== undefined) return;
      this.releaseLocalization = this.localizationValue?.subscribe(() => this.contextValue?.helpers.requestRender());
    }

    set stylesheetIntegration(value: StylesheetIntegrationCapabilityV1 | undefined) {
      if (this.integration === value) return;
      this.releaseStyles?.();
      this.releaseStyles = undefined;
      this.integration = value;
      this.registerStyles();
    }

    private registerStyles(): void {
      if (!this.isConnected || this.releaseStyles !== undefined) return;
      const root = this.getRootNode();
      // The activity element shares the host panel's root; it owns only this opt-in.
      if (root instanceof ShadowRoot) this.releaseStyles = this.integration?.registerRoot(root, { sharedUi: true });
    }

    set controller(value: GitUiController | undefined) {
      if (this.controllerValue === value) return;
      this.controllerValue = value;
      this.restart();
    }

    set context(value: WorkspacePanelContextV6 | undefined) {
      const previousKey = this.contextValue === undefined ? undefined : workspaceContextKey(this.contextValue);
      this.contextValue = value;
      if (previousKey !== (value === undefined ? undefined : workspaceContextKey(value))) this.restart();
    }

    connectedCallback(): void {
      this.registerStyles();
      this.subscribeLocalization();
      this.subscribeIcons();
      this.contextValue?.helpers.requestRender();
      window.addEventListener("popstate", this.onPopState);
      document.addEventListener("visibilitychange", this.onVisibilityChange);
      this.restart();
    }

    disconnectedCallback(): void {
      this.releaseIcons?.();
      this.releaseIcons = undefined;
      this.releaseLocalization?.();
      this.releaseLocalization = undefined;
      this.releaseStyles?.();
      this.releaseStyles = undefined;
      window.removeEventListener("popstate", this.onPopState);
      document.removeEventListener("visibilitychange", this.onVisibilityChange);
      if (this.controllerValue !== undefined && this.contextValue !== undefined) this.controllerValue.disconnect(this.contextValue);
      this.stopTimer();
    }

    private restart(): void {
      this.stopTimer();
      if (!this.isConnected || this.controllerValue === undefined || this.contextValue === undefined) return;
      this.controllerValue.connect(this.contextValue);
      // A hidden tab keeps no poll timer: the status is refreshed as soon as
      // the tab becomes visible again.
      if (document.visibilityState !== "hidden") this.startTimer();
    }

    private startTimer(): void {
      this.stopTimer();
      this.pollTimer = window.setInterval(() => {
        if (this.controllerValue !== undefined && this.contextValue !== undefined) this.controllerValue.poll(this.contextValue);
      }, GIT_POLL_INTERVAL_MS);
    }

    private stopTimer(): void {
      this.pollGeneration += 1;
      if (this.pollTimer !== undefined) window.clearInterval(this.pollTimer);
      this.pollTimer = undefined;
    }

    private readonly onPopState = () => {
      if (this.controllerValue !== undefined && this.contextValue !== undefined) this.controllerValue.handlePopState(this.contextValue);
    };

    private readonly onVisibilityChange = () => {
      if (!this.isConnected || this.controllerValue === undefined || this.contextValue === undefined) return;
      if (document.visibilityState === "hidden") {
        this.stopTimer();
        return;
      }
      this.startTimer();
      const pending = this.controllerValue.pendingRefresh(this.contextValue);
      if (pending === undefined) {
        this.controllerValue.poll(this.contextValue);
        return;
      }
      // The pending refresh may already have read status and be waiting on diffs.
      // Catch up after it settles, unless this polling lifetime has ended.
      const generation = this.pollGeneration;
      void pending.then(() => {
        if (generation !== this.pollGeneration || document.visibilityState === "hidden") return;
        if (this.contextValue !== undefined) this.controllerValue?.poll(this.contextValue);
      });
    };
  }
  customElements.define(activityElementTag, GitPanelActivityElement);
}

function submoduleBadge(html: HtmlTemplateTag, controller: GitUiController) {
  return html`<span class="submodule-badge">${controller.messages.t("submodule")}</span>`;
}

function gitSummary(html: HtmlTemplateTag, status: GitStatusResponse, controller: GitUiController) {
  const branch = status.branch ?? controller.messages.t("detached");
  const ahead = status.ahead ?? 0;
  const behind = status.behind ?? 0;
  return ahead === 0 && behind === 0
    ? html`<bdi dir="ltr">${branch}</bdi>`
    : controller.messages.rich("branchSummary", { branch, ahead, behind, name: (parts) => html`<bdi dir="ltr">${parts}</bdi>` });
}

function stateLabel(state: GitFileState): string {
  if (state === "untracked") return "?";
  if (state === "ignored") return "!";
  return state.slice(0, 1).toUpperCase();
}

function formatLineNumber(lineNumber: number | undefined, controller: GitUiController): string {
  return lineNumber === undefined ? "" : controller.localization.number(lineNumber, { useGrouping: false });
}

function createDiffView(response: GitDiffResponse, previous: GitDiffView | undefined): GitDiffView {
  if (previous?.response.hash !== response.hash) return { response, lines: undefined };
  // The hash covers diff text, not the metadata displayed beside it.
  if (previous.response.path === response.path && previous.response.staged === response.staged
    && previous.response.truncated === response.truncated) return previous;
  return { response, lines: previous.lines };
}

function workspaceContextKey(context: WorkspacePanelContextV6): string {
  return JSON.stringify([context.machine.id, context.workspace.projectId, context.workspace.id]);
}

class GitBackendUnavailableError extends Error {}

function gitError(error: unknown): "backendUnavailable" | "requestFailed" {
  if (error instanceof GitBackendUnavailableError) return "backendUnavailable";
  console.error("Git request failed", error);
  return "requestFailed";
}

const gitPanelStyles = `
  .git-panel { flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; overflow: hidden; color: var(--pi-text); background: var(--pi-bg); font: 13px var(--pi-font, system-ui, sans-serif); }
  .git-panel ${activityElementTag} { display: none; }
  .git-panel small, .git-panel .git-muted { color: var(--pi-muted); }
  .git-panel p { margin: 10px; }
  .git-panel .git-toolbar { overflow-x: auto; flex: 0 0 auto; font-size: 12px; color: var(--pi-muted); }
  .git-panel .git-toolbar-actions { margin-inline-start: auto; }
  .git-panel .git-toolbar > strong { display: flex; align-items: center; padding-inline: 10px; font-weight: 500; }
  .git-panel .git-toolbar .ui-button { white-space: nowrap; }
  .git-panel .git-toolbar .ui-button[aria-pressed="true"] { background: var(--pi-surface-hover); color: var(--pi-text); }
  .git-panel .git-stale { border: 1px solid var(--pi-warning-border); border-radius: 999px; color: var(--pi-warning); padding: 1px 6px; font-size: 12px; align-self: center; }
  .git-panel .git-error { flex: 0 0 auto; margin: 8px; border: 1px solid var(--pi-danger); border-radius: 7px; color: var(--pi-danger); padding: 8px; }
  .git-panel .git-split { flex: 1 1 auto; min-height: 0; display: grid; grid-template-rows: minmax(160px, 34%) minmax(0, 1fr); }
  .git-panel .git-file-list { border-bottom: 1px solid var(--pi-border); }
  .git-panel [data-git-state] { --git-status-color: var(--pi-muted); }
  .git-panel [data-git-state="added"], .git-panel [data-git-state="untracked"] { --git-status-color: var(--pi-success); }
  .git-panel [data-git-state="modified"] { --git-status-color: var(--pi-warning); }
  .git-panel [data-git-state="deleted"], .git-panel [data-git-state="conflicted"] { --git-status-color: var(--pi-danger); }
  .git-panel [data-git-state="renamed"], .git-panel [data-git-state="copied"] { --git-status-color: var(--pi-accent); }
  .git-panel [data-git-state] .ui-file-label, .git-panel .git-status { color: var(--git-status-color); }
  .git-panel .git-status { font-weight: 600; }
  .git-panel .git-file-details { display: flex; align-items: center; gap: 8px; white-space: nowrap; }
  .git-panel .git-staging { color: var(--pi-muted); font-size: 11px; white-space: nowrap; }
  .git-panel .git-summary { margin: 10px 12px 8px; color: var(--pi-muted); }
  .git-panel .submodule-badge { display: inline-block; margin-inline-start: 6px; border: 1px solid var(--pi-border); border-radius: 999px; color: var(--pi-muted); padding: 0 5px; font-size: 11px; font-weight: 400; vertical-align: baseline; }
  .git-panel .git-viewer { min-height: 0; overflow: auto; display: flex; flex-direction: column; }
  .git-panel .git-diffs { flex: 1 1 auto; min-height: 0; overflow: auto; display: grid; grid-template-rows: minmax(120px, 1fr) minmax(120px, 1fr); }
  .git-panel .git-diffs.is-single { grid-template-rows: minmax(0, 1fr); }
  .git-panel .git-diff-section { min-height: 0; display: flex; flex-direction: column; border-bottom: 1px solid var(--pi-border); }
  .git-panel .git-diff-section:last-child { border-bottom: 0; }
  .git-panel .git-viewer-header { position: sticky; top: 0; display: flex; justify-content: space-between; gap: 8px; padding: 8px; border-bottom: 1px solid var(--pi-border-muted); background: var(--pi-bg); }
  .git-panel .git-viewer-header strong { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .git-panel .git-diff-scroller { flex: 1 1 auto; min-height: 0; overflow: auto; background: var(--pi-bg); }
  .git-panel .git-diff-grid { display: grid; grid-template-columns: max-content max-content 2ch max-content; width: max-content; min-width: 100%; padding: 6px 0; font: 12px var(--pi-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace); line-height: 1.45; }
  .git-panel .git-diff-line { display: contents; }
  .git-panel .git-diff-cell { min-height: 1.45em; white-space: pre; }
  .git-panel .git-line-number { min-width: 4ch; padding: 0 8px; border-right: 1px solid var(--pi-border-muted); color: var(--pi-dim); text-align: right; user-select: none; }
  .git-panel .git-prefix { padding: 0 4px; color: var(--pi-dim); text-align: center; user-select: none; }
  .git-panel .git-content { padding: 0 12px 0 4px; }
  .git-panel .git-diff-cell.meta, .git-panel .git-diff-cell.marker { color: var(--pi-dim); }
  .git-panel .git-diff-cell.hunk { background: color-mix(in srgb, var(--pi-accent) 9%, transparent); color: var(--pi-accent); }
  .git-panel .git-diff-cell.add { background: color-mix(in srgb, var(--pi-success) 12%, transparent); }
  .git-panel .git-diff-cell.remove { background: color-mix(in srgb, var(--pi-danger) 12%, transparent); }
  .git-panel .git-content.add .inline-change { border-radius: 2px; background: color-mix(in srgb, var(--pi-success) 36%, transparent); color: var(--pi-text); }
  .git-panel .git-content.remove .inline-change { border-radius: 2px; background: color-mix(in srgb, var(--pi-danger) 36%, transparent); color: var(--pi-text); }
`;

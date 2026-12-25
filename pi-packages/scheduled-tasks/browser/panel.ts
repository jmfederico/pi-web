import { css, html, LitElement, nothing } from "lit";
import { keyed } from "lit/directives/keyed.js";
import { repeat } from "lit/directives/repeat.js";
import type { ApplicationPanelContextV6, LocalizedMessages, PluginLocalization, StylesheetIntegrationCapabilityV1 } from "@jmfederico/pi-web/plugin-api";
import definitions from "./messages.js";
import type { AttentionBadge } from "./attentionBadge.js";
import { needsAttention, overviewGroups, reportPreview } from "./overview.js";
import { loadTargetNames, type TargetNames } from "./targetNames.js";
import { readTaskPrompt, readExecutionPrompt, readHistory, readOverview, type ExecutionView, type HistoryPage, type TaskOverview, type TaskView } from "./responses.js";
import { EXECUTION_STATUSES } from "../executionStatus.js";
import { dashboardQuery, readDashboardPosition, taskScopes, type HistoryFilters, type HistoryPosition, type ListView, type TaskScope, type View } from "./dashboardRoute.js";

const PAGE_SIZE = 20;

interface HistoryState extends HistoryPosition {
  page: HistoryPage | undefined;
  snapshot: number | undefined;
}

function newHistory(): HistoryState {
  return { filters: { from: "", through: "", status: "" }, offset: 0, page: undefined, snapshot: undefined };
}

function dateBoundary(day: string, nextDay = false): string {
  const date = new Date(`${day}T00:00:00`);
  if (nextDay) date.setDate(date.getDate() + 1);
  return date.toISOString();
}

export const panelTag = "pi-web-scheduled-tasks-panel";
export interface PanelContent {
  localization: PluginLocalization;
  messages: LocalizedMessages<typeof definitions>;
  styles: StylesheetIntegrationCapabilityV1;
  lifetimeSignal: AbortSignal;
  badge: Pick<AttentionBadge, "beginOverview">;
}

export class ScheduledTasksPanel extends LitElement {
  private contentValue: PanelContent | undefined;
  private contextValue: ApplicationPanelContextV6 | undefined;
  private releaseStyles: (() => void) | undefined;
  private releaseLocalization: (() => void) | undefined;
  private pending: AbortController | undefined;
  private tasks: TaskOverview[] = [];
  private scope: TaskScope = "all";
  private targetNames: TargetNames | undefined;
  private allRuns = newHistory();
  private taskRuns = newHistory();
  private taskId: string | undefined;
  private view: View = "overview";
  private listPosition = { overview: 0, history: 0 };
  private taskOrigin: ListView = "overview";
  private taskOriginRun: string | undefined;
  private get history() { return this.view === "task" ? this.taskRuns : this.allRuns; }
  private archivedExpanded = false;
  private busy = false;
  private loaded = false;
  private issue: "unavailable" | "loadFailed" | "invalidResponse" | "navigationFailed" | undefined;
  private diagnostic: string | undefined;
  private readonly prompts = new Map<string, { controller: AbortController; text?: string; error?: "loadFailed" | "invalidResponse" }>();
  private clearPrompts(kind?: "execution"): void {
    for (const [key, prompt] of this.prompts) {
      if (kind === "execution" && !key.startsWith("execution:")) continue;
      prompt.controller.abort();
      this.prompts.delete(key);
    }
  }
  private readonly stop = () => { this.pending?.abort(); this.clearPrompts(); };

  set content(value: PanelContent) {
    if (value === this.contentValue) return;
    this.detach();
    this.contentValue = value;
    if (this.isConnected) this.attach();
    this.requestUpdate();
  }
  set context(value: ApplicationPanelContextV6) {
    const previous = this.contextValue;
    this.contextValue = value;
    if (previous?.machine.id === value.machine.id && !!previous.helpers.machine.backend === !!value.helpers.machine.backend) {
      const before = previous.state;
      const after = value.state;
      const scopeChanged = this.scope === "project" ? before.selectedProject?.id !== after.selectedProject?.id
        : this.scope === "workspace" && (before.selectedWorkspace?.id !== after.selectedWorkspace?.id
          || before.selectedWorkspace?.projectId !== after.selectedWorkspace?.projectId);
      if (scopeChanged) {
        if (!this.canUseScope(this.scope)) this.scope = "all";
        this.resetHistory(this.allRuns);
        this.listPosition = { overview: 0, history: 0 };
      }
      const positionChanged = this.restorePosition();
      if (positionChanged || (scopeChanged && this.view === "history" && !this.invalidDateRange)) {
        this.clearPrompts();
        if (this.isConnected) void this.load();
      }
      if (positionChanged || before.selectedProject !== after.selectedProject || before.selectedWorkspace !== after.selectedWorkspace) this.requestUpdate();
      return;
    }
    this.scope = "all";
    this.targetNames = undefined;
    this.pending?.abort();
    this.clearPrompts();
    this.tasks = []; this.allRuns = newHistory(); this.taskRuns = newHistory(); this.taskId = undefined; this.view = "overview";
    this.listPosition = { overview: 0, history: 0 }; this.archivedExpanded = false; this.loaded = false;
    this.taskOrigin = "overview"; this.taskOriginRun = undefined;
    this.restorePosition();
    if (this.isConnected) void this.load();
  }
  private restorePosition(): boolean {
    const navigation = this.contextValue?.navigation;
    if (navigation?.patch === undefined) return false;
    const position = readDashboardPosition(navigation.query);
    const scope = this.canUseScope(position.scope) ? position.scope : "all";
    const viewChanged = this.view !== position.view || this.taskId !== position.taskId;
    const scopeChanged = this.scope !== scope;
    if (viewChanged) {
      if (this.isConnected) this.saveListPosition();
      this.taskOriginRun = undefined;
    }
    this.view = position.view; this.taskId = position.taskId; this.taskOrigin = position.taskOrigin;
    this.scope = scope;
    const allRunsChanged = this.restoreHistory(this.allRuns, position.allRuns, scopeChanged);
    const taskRunsChanged = this.restoreHistory(this.taskRuns, position.taskRuns, viewChanged && this.view === "task");
    return viewChanged || scopeChanged || (this.view === "history" && allRunsChanged) || (this.view === "task" && taskRunsChanged);
  }
  private restoreHistory(state: HistoryState, position: HistoryPosition, resetSnapshot: boolean): boolean {
    const { from, through, status } = state.filters;
    const filtersChanged = from !== position.filters.from || through !== position.filters.through || status !== position.filters.status;
    if (filtersChanged || resetSnapshot) state.snapshot = undefined;
    if (!filtersChanged && !resetSnapshot && state.offset === position.offset) return false;
    state.filters = position.filters; state.offset = position.offset; state.page = undefined;
    return true;
  }
  private persistPosition(): void {
    try {
      this.contextValue?.navigation?.patch?.(dashboardQuery({
        view: this.view, scope: this.scope, taskId: this.taskId, taskOrigin: this.taskOrigin,
        allRuns: this.allRuns, taskRuns: this.taskRuns,
      }));
    } catch {
      this.issue = "navigationFailed";
      this.requestUpdate();
    }
  }
  override connectedCallback(): void {
    super.connectedCallback();
    this.attach();
    void this.load();
  }
  override disconnectedCallback(): void {
    this.pending?.abort();
    this.detach();
    super.disconnectedCallback();
  }
  private attach(): void {
    const content = this.contentValue;
    if (!content) return;
    if (this.shadowRoot) this.releaseStyles ??= content.styles.registerRoot(this.shadowRoot, { sharedUi: true });
    this.releaseLocalization ??= content.localization.subscribe(() => { this.requestUpdate(); });
    content.lifetimeSignal.addEventListener("abort", this.stop, { once: true });
  }
  private detach(): void {
    this.clearPrompts();
    this.releaseStyles?.(); this.releaseStyles = undefined;
    this.releaseLocalization?.(); this.releaseLocalization = undefined;
    this.contentValue?.lifetimeSignal.removeEventListener("abort", this.stop);
  }
  private async load(): Promise<void> {
    this.pending?.abort();
    const controller = new AbortController(); this.pending = controller;
    const context = this.contextValue;
    if (!context || !this.contentValue || this.contentValue.lifetimeSignal.aborted) return;
    this.issue = undefined; this.diagnostic = undefined;
    if (!context.helpers.machine.backend) { this.issue = "unavailable"; this.busy = false; this.requestUpdate(); return; }
    this.busy = true; this.requestUpdate();
    try {
      const peer = context.helpers.machine.backend.forScope({ kind: "machine" });
      if (!peer.request) throw new Error("Scheduled tasks backend does not support requests");
      const options = { signal: controller.signal };
      const updateBadge = this.contentValue.badge.beginOverview(context);
      const state = this.history;
      const [overview, history] = await Promise.all([
        peer.request("overview", {}, options),
        this.view === "overview" || this.invalidDateRange ? Promise.resolve(null) : peer.request("history", this.historyInput(), options),
      ]);
      if (controller.signal.aborted) return;
      try {
        const tasks = readOverview(overview);
        const page = history === null ? undefined : readHistory(history);
        this.tasks = tasks; this.loaded = true;
        if (page) { state.page = page; state.snapshot = page.snapshot; }
        updateBadge(tasks.filter(needsAttention).length);
        void this.refreshTargetNames(context, [...tasks, ...(page?.executions.map((execution) => execution.task) ?? [])], controller.signal);
      } catch { this.issue = "invalidResponse"; }
    } catch (error) {
      if (controller.signal.aborted) return;
      this.issue = "loadFailed";
      this.diagnostic = error instanceof Error ? error.message : String(error);
    } finally {
      if (!controller.signal.aborted) { this.busy = false; this.requestUpdate(); }
    }
  }
  private async refreshTargetNames(context: ApplicationPanelContextV6, tasks: TaskView[], signal: AbortSignal): Promise<void> {
    const names = await loadTargetNames(context.helpers.machine.catalog, tasks, signal);
    if (signal.aborted) return;
    this.targetNames = names;
    this.requestUpdate();
  }
  private canUseScope(scope: TaskScope): boolean {
    const state = this.contextValue?.state;
    return scope === "all" || (scope === "project" ? !!state?.selectedProject : !!state?.selectedWorkspace);
  }
  private tasksInScope(): TaskOverview[] {
    const state = this.contextValue?.state;
    switch (this.scope) {
      case "all": return this.tasks;
      case "project": return this.tasks.filter((task) => task.projectId === state?.selectedProject?.id);
      case "workspace": {
        const workspace = state?.selectedWorkspace;
        return this.tasks.filter((task) => task.projectId === workspace?.projectId && task.workspaceId === workspace.id);
      }
    }
  }
  private historyInput() {
    const { filters, offset, snapshot } = this.history;
    const state = this.contextValue?.state;
    const workspace = this.view === "history" && this.scope === "workspace" ? state?.selectedWorkspace : undefined;
    const projectId = this.view === "history" && this.scope === "project" ? state?.selectedProject?.id : workspace?.projectId;
    return {
      limit: PAGE_SIZE, offset,
      ...(snapshot === undefined ? {} : { snapshot }),
      ...(this.taskId === undefined ? {} : { taskId: this.taskId }),
      ...(projectId === undefined ? {} : { projectId }),
      ...(workspace === undefined ? {} : { workspaceId: workspace.id }),
      ...(filters.from === "" ? {} : { from: dateBoundary(filters.from) }),
      ...(filters.through === "" ? {} : { before: dateBoundary(filters.through, true) }),
      ...(filters.status === "" ? {} : { status: filters.status }),
    };
  }
  private get invalidDateRange(): boolean {
    const { from, through } = this.history.filters;
    return from !== "" && through !== "" && from > through;
  }
  private resetHistory(state = this.history): void {
    state.offset = 0; state.page = undefined; state.snapshot = undefined;
  }
  private changeFilters(filters: Partial<HistoryFilters>): void {
    Object.assign(this.history.filters, filters);
    this.clearPrompts("execution");
    this.resetHistory();
    void this.load();
    this.persistPosition();
  }
  private changeScope(scope: TaskScope): void {
    if (this.scope === scope) return;
    this.scope = scope;
    this.resetHistory(this.allRuns);
    this.listPosition = { overview: 0, history: 0 };
    const body = this.renderRoot.querySelector(".body");
    if (body) body.scrollTop = 0;
    if (this.view === "history") { this.clearPrompts(); void this.load(); }
    else this.requestUpdate();
    this.persistPosition();
  }
  private saveListPosition(): void {
    if (this.view !== "task") this.listPosition[this.view] = this.renderRoot.querySelector(".body")?.scrollTop ?? 0;
  }
  private async focusView(view: View, scrollTop: number | undefined, taskId?: string, runId?: string): Promise<void> {
    await this.updateComplete;
    if (this.view !== view) return;
    const button = [...this.renderRoot.querySelectorAll<HTMLButtonElement>("[data-task-id]")].find((control) =>
      control.dataset["taskId"] === taskId && control.dataset["runId"] === runId);
    const heading = this.renderRoot.querySelector<HTMLElement>(scrollTop === undefined ? "#run-history-title" : ".view-title");
    const body = this.renderRoot.querySelector(".body");
    if (body && scrollTop !== undefined) body.scrollTop = scrollTop;
    // Reopened lists may be shorter when run disclosures were previously expanded.
    button?.scrollIntoView({ block: "nearest", inline: "nearest" });
    (button ?? heading)?.focus({ preventScroll: scrollTop !== undefined });
  }
  private showTask(taskId: string, runId?: string): void {
    if (this.view === "task") return;
    this.saveListPosition();
    this.taskOrigin = this.view;
    this.taskOriginRun = runId;
    this.clearPrompts();
    this.taskId = taskId; this.view = "task"; this.taskRuns = newHistory();
    void this.load();
    this.persistPosition();
    void this.focusView("task", 0);
  }
  private showList(view: ListView): void {
    if (this.view === view) return;
    this.saveListPosition();
    this.clearPrompts();
    const returnTask = this.view === "task" && this.taskOrigin === view ? this.taskId : undefined;
    this.view = view; this.taskId = undefined;
    void this.load();
    this.persistPosition();
    void this.focusView(view, this.listPosition[view], returnTask, returnTask === undefined ? undefined : this.taskOriginRun);
  }
  private async page(offset: number): Promise<void> {
    const state = this.history;
    const view = this.view;
    this.clearPrompts("execution");
    state.offset = offset; state.page = undefined;
    const pending = this.load();
    this.persistPosition();
    const request = this.pending;
    await pending;
    if (this.pending === request) await this.focusView(view, undefined);
  }
  private refresh(): void {
    if (this.history.offset === 0 && this.view !== "overview") this.history.snapshot = undefined;
    void this.load();
  }
  private conversationUrl(execution: ExecutionView): string {
    const url = new URL(window.location.href);
    url.search = new URLSearchParams({
      machine: this.contextValue?.machine.id ?? "", project: execution.task.projectId,
      workspace: execution.task.workspaceId, session: execution.sessionId ?? "", view: "chat",
    }).toString();
    url.hash = "";
    return url.href;
  }
  private async openConversation(execution: ExecutionView): Promise<void> {
    const context = this.contextValue;
    if (!context || execution.sessionId === null) return;
    try {
      await context.helpers.navigate({ machineId: context.machine.id, projectId: execution.task.projectId, workspaceId: execution.task.workspaceId, sessionId: execution.sessionId, view: "chat" });
    } catch {
      if (this.contextValue?.machine.id !== context.machine.id || !this.isConnected) return;
      this.issue = "navigationFailed"; this.requestUpdate();
    }
  }
  private time(at: string, timeZone?: string): string {
    return this.contentValue?.localization.date(new Date(at), { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short", ...(timeZone === undefined ? {} : { timeZone }) }) ?? at;
  }
  private renderTarget(task: TaskView) {
    return this.contentValue?.messages.t("target", { project: task.projectId, workspace: task.workspaceId });
  }
  private renderNext(task: TaskView) {
    const messages = this.contentValue?.messages;
    if (!messages) return nothing;
    if (task.archived) return messages.t("archived");
    if (task.paused) return messages.t("paused");
    return task.nextDue === null ? messages.t("noNext") : messages.t("next", { at: this.time(task.nextDue, task.timezone) });
  }
  private renderTargetNames(task: TaskView) {
    const messages = this.contentValue?.messages;
    if (!messages) return nothing;
    const state = this.contextValue?.state;
    const project = state?.selectedProject?.id === task.projectId ? state.selectedProject.name : this.targetNames?.projects.get(task.projectId);
    const selectedWorkspace = state?.selectedWorkspace;
    const workspace = selectedWorkspace?.projectId === task.projectId && selectedWorkspace.id === task.workspaceId
      ? selectedWorkspace.label : this.targetNames?.workspaces.get(task.projectId)?.get(task.workspaceId);
    const label = this.targetNames === undefined && (project === undefined || workspace === undefined)
      ? messages.t("loadingTarget")
      : messages.t("namedTarget", { project: project ?? messages.t("unknownProject"), workspace: workspace ?? messages.t("unknownWorkspace") });
    return html`<p class="meta target-names" dir="auto">${label}</p>`;
  }
  private renderNotices(execution: ExecutionView) {
    const messages = this.contentValue?.messages;
    if (!messages) return nothing;
    return execution.notices?.map((notice) => html`<p class="run-warning">${messages.t("runWarning", { notice })}</p>`) ?? nothing;
  }
  private async loadPrompt(key: string, execution: boolean, id: string): Promise<void> {
    if (this.prompts.has(key)) return;
    const context = this.contextValue;
    if (!context?.helpers.machine.backend) return;
    const state: { controller: AbortController; text?: string; error?: "loadFailed" | "invalidResponse" } = { controller: new AbortController() };
    this.prompts.set(key, state);
    this.requestUpdate();
    try {
      const peer = context.helpers.machine.backend.forScope({ kind: "machine" });
      if (!peer.request) throw new Error("Scheduled tasks backend does not support requests");
      const response = await peer.request(
        execution ? "execution" : "inspect", execution ? { executionId: id } : { taskId: id }, { signal: state.controller.signal },
      );
      if (state.controller.signal.aborted) return;
      try { state.text = execution ? readExecutionPrompt(response) : readTaskPrompt(response); }
      catch { state.error = "invalidResponse"; }
    } catch {
      if (state.controller.signal.aborted) return;
      state.error = "loadFailed";
    } finally {
      if (!state.controller.signal.aborted) this.requestUpdate();
    }
  }
  private renderPrompt(task: TaskView, execution?: ExecutionView) {
    const messages = this.contentValue?.messages;
    if (!messages) return nothing;
    const key = execution ? `execution:${execution.id}` : `task:${task.id}:${String(task.revision)}`;
    const state = this.prompts.get(key);
    const load = () => { void this.loadPrompt(key, !!execution, execution?.id ?? task.id); };
    return keyed(key, html`<details class="prompt" @toggle=${(event: Event) => {
      if (event.currentTarget instanceof HTMLDetailsElement && event.currentTarget.open && event.currentTarget.isConnected) load();
    }}><summary>${messages.t(execution ? "promptUsed" : "prompt")}</summary>
      ${state?.error ? html`<div role="alert"><p class="meta">${messages.t("promptLoadFailed")}</p>
        <button type="button" class="ui-button ui-button--action" @click=${() => { this.prompts.delete(key); load(); }}>${messages.t("retryPrompt")}</button></div>`
        : state?.text !== undefined ? html`<p class="prompt-text" dir="auto">${state.text}</p>`
        : html`<p class="meta" role="status">${messages.t("loadingPrompt")}</p>`}
    </details>`);
  }
  private renderTechnical(task: TaskView, execution?: ExecutionView) {
    const content = this.contentValue;
    if (!content) return nothing;
    const { messages, localization } = content;
    return html`<details class="technical"><summary>${messages.t("technical")}</summary>
      <div class="detail-stack meta">
        <span>${this.renderTarget(task)}</span>
        ${task.model !== undefined ? html`<span>${messages.t("requestedModel", { value: task.model })}</span>` : nothing}
        ${task.thinkingLevel !== undefined ? html`<span>${messages.t("requestedThinking", { value: task.thinkingLevel })}</span>` : nothing}
        ${execution?.model !== undefined ? html`<span>${messages.t("effectiveModel", { value: execution.model })}</span>` : nothing}
        ${execution?.thinkingLevel !== undefined ? html`<span>${messages.t("effectiveThinking", { value: execution.thinkingLevel })}</span>` : nothing}
        <span>${task.schedule.kind === "cron" ? html`<code>${task.schedule.expression}</code>` : messages.t("once", { at: localization.date(new Date(task.schedule.at), { dateStyle: "full", timeStyle: "long", timeZone: task.timezone }) })} · ${task.timezone}</span>
        ${execution ? html`<span>${messages.t(execution.trigger)} · ${messages.t("recordedAt", { at: this.time(execution.createdAt) })}</span>
          <span>${messages.t("execution", { id: execution.id, revision: execution.task.revision })}</span>
          ${execution.sessionId !== null ? html`<span>${messages.t("conversation", { id: execution.sessionId })}</span>` : nothing}
          ${execution.dispatchError !== null ? html`<p class="diagnostic">${execution.dispatchError}</p>` : nothing}` : nothing}
      </div>
    </details>`;
  }
  private renderConversation(execution: ExecutionView) {
    const messages = this.contentValue?.messages;
    if (!messages || execution.sessionId === null) return nothing;
    return html`<a class="conversation" href=${this.conversationUrl(execution)} @click=${(event: MouseEvent) => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      void this.openConversation(execution);
    }}>${messages.t("openConversation")}</a>`;
  }
  private renderRun(execution: ExecutionView, showDetails = false) {
    const messages = this.contentValue?.messages;
    if (!messages) return nothing;
    const help = execution.status === "uncertain" ? "uncertainHelp"
      : showDetails && execution.status === "failed" ? "failedHelp"
      : showDetails && execution.status === "errored" ? "erroredHelp" : undefined;
    return html`<div class="execution">
      <div class="run-line"><strong class="outcome" data-status=${execution.status}>${messages.t(execution.status)}</strong>
        <span class="meta">${messages.t("recordedAt", { at: this.time(execution.createdAt) })}</span></div>
      ${this.renderReportPreview(execution)}
      ${help ? html`<p class="meta">${messages.t(help)}</p>` : nothing}
      ${this.renderConversation(execution)}
      ${showDetails ? html`<details class="run-details"><summary>${messages.t("runDetails")}</summary>
        ${this.renderNotices(execution)}
        ${this.renderPrompt(execution.task, execution)}
        ${this.renderTechnical(execution.task, execution)}
      </details>` : nothing}
    </div>`;
  }
  private renderTaskLink(task: TaskView, runId?: string) {
    const messages = this.contentValue?.messages;
    if (!messages) return nothing;
    return html`<button type="button" class="ui-button task-link" data-task-id=${task.id}
      data-run-id=${runId ?? nothing} aria-label=${messages.t("viewTask", { name: task.name })}
      @click=${() => { this.showTask(task.id, runId); }}>${task.name}</button>`;
  }
  private renderReportPreview(execution: ExecutionView) {
    const messages = this.contentValue?.messages;
    if (!messages || !execution.latestReport) return nothing;
    const { summary } = execution.latestReport;
    const preview = reportPreview(summary);
    return preview.truncated ? keyed(execution.id, html`<div class="overview-report">
      <details class="result"><summary>${messages.t("readReport")}</summary>
        <p class="summary" dir="auto">${summary}</p>
      </details>
      <p class="report-preview" dir="auto">${preview.text}…</p>
    </div>`) : html`<p class="report-preview" dir="auto">${preview.text}</p>`;
  }
  private renderOverviewTask(task: TaskOverview) {
    const messages = this.contentValue?.messages;
    if (!messages) return nothing;
    const execution = task.latestExecution;
    return html`<article class="task" data-attention=${needsAttention(task)}>
      <div class="task-heading">
        <h3>${this.renderTaskLink(task)}</h3>
        <p class="next meta">${this.renderNext(task)}</p>
      </div>
      ${this.renderTargetNames(task)}
      ${execution ? this.renderRun(execution) : html`<p class="meta">${messages.t("noExecution")}</p>`}
    </article>`;
  }
  private renderScopeFilter() {
    const messages = this.contentValue?.messages;
    if (!messages) return nothing;
    const labels = { all: "scopeAll", project: "scopeProject", workspace: "scopeWorkspace" } as const;
    return html`<div class="ui-tabs scope-filter" role="group" aria-label=${messages.t(this.view === "history" ? "filterRuns" : "filterTasks")}>
      ${taskScopes.map((scope) => html`<button type="button" class="ui-button ui-tab" aria-pressed=${String(this.scope === scope)}
        ?disabled=${!this.canUseScope(scope)} @click=${() => { this.changeScope(scope); }}>${messages.t(scope === "all" && this.view === "history" ? "scopeAllRuns" : labels[scope])}</button>`)}
    </div>`;
  }
  private renderOverview() {
    const messages = this.contentValue?.messages;
    if (!messages) return nothing;
    if (this.tasks.length === 0) return html`<section class="empty"><h2 class="view-title" tabindex="-1">${messages.t("emptyTasks")}</h2><p class="meta">${messages.t("emptyGuidance")}</p></section>`;
    const tasks = this.tasksInScope();
    const groups = overviewGroups(tasks);
    return html`
      ${tasks.length === 0 ? html`<p class="quiet view-title" tabindex="-1">${messages.t(this.scope === "project" ? "emptyProject" : "emptyWorkspace")}</p>` : nothing}
      ${groups.attention.length ? html`<section aria-labelledby="attention-title">
        <h2 id="attention-title" class="view-title" tabindex="-1">${messages.t("attention")}</h2>
        ${repeat(groups.attention, (task) => task.id, (task) => this.renderOverviewTask(task))}
      </section>` : nothing}
      ${groups.current.length ? html`<section aria-labelledby="tasks-title"><h2 id="tasks-title" class="view-title" tabindex="-1">${messages.t("tasks")}</h2>
        ${repeat(groups.current, (task) => task.id, (task) => this.renderOverviewTask(task))}
      </section>` : nothing}
      ${groups.archived.length ? html`<details class="archived-tasks" ?open=${this.archivedExpanded} @toggle=${(event: Event) => { if (event.currentTarget instanceof HTMLDetailsElement && event.currentTarget.isConnected) this.archivedExpanded = event.currentTarget.open; }}><summary class="view-title">${messages.t("archivedTasks", { count: groups.archived.length })}</summary>
        ${repeat(groups.archived, (task) => task.id, (task) => this.renderOverviewTask(task))}
      </details>` : nothing}`;
  }
  private renderHistoryFilters() {
    const messages = this.contentValue?.messages;
    if (!messages) return nothing;
    const { from, through, status } = this.history.filters;
    return html`<div class="history-filters" role="group" aria-label=${messages.t("filterRuns")}>
      <label>${messages.t("runFrom")}<input class="ui-select" type="date" .value=${from} @change=${(event: Event) => {
        if (event.currentTarget instanceof HTMLInputElement) this.changeFilters({ from: event.currentTarget.value });
      }}></label>
      <label>${messages.t("runThrough")}<input class="ui-select" type="date" .value=${through} @change=${(event: Event) => {
        if (event.currentTarget instanceof HTMLInputElement) this.changeFilters({ through: event.currentTarget.value });
      }}></label>
      <label>${messages.t("runOutcome")}<select class="ui-select" .value=${status} @change=${(event: Event) => {
        if (!(event.currentTarget instanceof HTMLSelectElement)) return;
        const value = event.currentTarget.value;
        this.changeFilters({ status: EXECUTION_STATUSES.find((candidate) => candidate === value) ?? "" });
      }}><option value="">${messages.t("anyOutcome")}</option>${EXECUTION_STATUSES.map((outcome) => html`<option value=${outcome}>${messages.t(outcome)}</option>`)}</select></label>
      ${from || through || status ? html`<button type="button" class="ui-button ui-button--action" @click=${() => { this.changeFilters({ from: "", through: "", status: "" }); }}>${messages.t("clearFilters")}</button>` : nothing}
    </div>
    ${this.invalidDateRange ? html`<p role="alert" class="error">${messages.t("invalidRunDates")}</p>` : nothing}`;
  }
  private renderHistory() {
    const messages = this.contentValue?.messages;
    if (!messages) return nothing;
    const selected = this.tasks.find((task) => task.id === this.taskId);
    const { offset, page, filters } = this.history;
    const nextOffset = page?.nextOffset ?? null;
    const filtered = !!(filters.from || filters.through || filters.status || (this.view === "history" && this.scope !== "all"));
    return html`
      ${selected ? html`<div class="detail-heading">
        <div class="task-heading"><h2 class="view-title" tabindex="-1">${selected.name}</h2><p class="next meta">${this.renderNext(selected)}</p></div>
        ${this.renderTargetNames(selected)}${this.renderPrompt(selected)}${this.renderTechnical(selected)}
      </div>` : nothing}
      <section aria-labelledby="run-history-title">
        <h2 id="run-history-title" class=${selected ? "" : "view-title"} tabindex="-1">${messages.t("history")}</h2>
        ${this.renderHistoryFilters()}
        ${page?.executions.length === 0 && !this.busy ? html`<p class="quiet">${messages.t(filtered ? "noMatchingRuns" : selected && offset === 0 ? "noExecution" : "emptyHistory")}</p>` : nothing}
        ${repeat(page?.executions ?? [], (execution) => execution.id, (execution) => html`<article class="history-entry">
          ${this.view === "history" ? html`<h3>${this.renderTaskLink(execution.task, execution.id)}</h3>` : nothing}
          ${selected?.projectId === execution.task.projectId && selected.workspaceId === execution.task.workspaceId ? nothing : this.renderTargetNames(execution.task)}
          ${this.renderRun(execution, true)}</article>`)}
        ${offset > 0 || nextOffset !== null ? html`<nav class="pages" aria-label=${messages.t("runPages")}>
          <button type="button" class="ui-button ui-button--action" ?disabled=${this.busy || offset === 0} @click=${() => this.page(Math.max(0, offset - PAGE_SIZE))}>${messages.t("previous")}</button>
          <span class="meta">${messages.t("pageNumber", { page: Math.floor(offset / PAGE_SIZE) + 1 })}</span>
          <button type="button" class="ui-button ui-button--action" ?disabled=${this.busy || nextOffset === null} @click=${() => nextOffset === null ? undefined : this.page(nextOffset)}>${messages.t("nextPage")}</button>
        </nav>` : nothing}
      </section>`;
  }
  override render() {
    const content = this.contentValue;
    if (!content) return nothing;
    const { messages, localization } = content;
    return html`<div class="panel" dir=${localization.direction}>
      <header class="ui-toolbar">
        <nav class="ui-tabs" aria-label=${messages.t("title")}>
          <button type="button" class="ui-button ui-tab" aria-pressed=${String(this.view === "overview")} @click=${() => { this.showList("overview"); }}>${messages.t("tasks")}</button>
          <button type="button" class="ui-button ui-tab" aria-pressed=${String(this.view === "history")} @click=${() => { this.showList("history"); }}>${messages.t("history")}</button>
        </nav>
        <div class="ui-toolbar-group"><button type="button" class="ui-button" ?disabled=${this.busy || (this.view !== "overview" && this.invalidDateRange)} @click=${() => { this.refresh(); }}>${messages.t("refresh")}</button></div>
      </header>
      ${this.view === "task" ? nothing : html`<div class="ui-toolbar">${this.renderScopeFilter()}</div>`}
      <div class="body" aria-busy=${this.busy}><div class="reading-width">
        ${this.view === "task" ? html`<button type="button" class="ui-button ui-button--action back" @click=${() => { this.showList(this.taskOrigin); }}>${messages.t(this.taskOrigin === "history" ? "backToHistory" : "backToTasks")}</button>` : nothing}
        ${this.issue ? html`<div role="alert" class="error"><p>${messages.t(this.issue)}</p>${this.diagnostic !== undefined ? html`<details><summary>${messages.t("errorDetails")}</summary><p class="diagnostic">${this.diagnostic}</p></details>` : nothing}</div>` : nothing}
        ${this.busy && (this.view === "overview" ? !this.loaded : this.history.page === undefined) ? html`<p role="status" class="meta">${messages.t("loading")}</p>` : nothing}
        ${this.targetNames?.lookupFailed === true ? html`<p class="catalog-warning meta" role="status">${messages.t("targetLookupFailed")}</p>` : nothing}
        ${this.loaded ? this.view === "overview" ? this.renderOverview() : this.renderHistory() : nothing}
        ${this.view === "overview" && this.loaded ? html`<footer>
          <details class="guidance"><summary>${messages.t("manage")}</summary><p class="meta">${messages.t("guidance")}</p></details>
        </footer>` : nothing}
      </div></div>
    </div>`;
  }
  static override styles = css`
    :host { display: flex; flex: 1; min-height: 0; min-width: 0; color: var(--pi-text); font: 13px var(--pi-font-ui, system-ui, sans-serif); }
    .panel { display: flex; flex: 1; flex-direction: column; min-width: 0; min-height: 0; }
    .body { overflow: auto; padding: 20px 16px; min-height: 0; overflow-wrap: anywhere; }
    .reading-width { max-inline-size: 760px; margin-inline: auto; }
    h2 { font-size: 15px; margin: 0; font-weight: 600; }
    h3 { font-size: 14px; margin: 0; min-width: 0; }
    p { margin: 0; line-height: 1.5; }
    section + section { margin-top: 28px; }
    header .ui-tabs, .scope-filter { flex: 1 1 auto; }
    .task-heading, .run-line { display: flex; align-items: baseline; gap: 2px 12px; flex-wrap: wrap; }
    .task-heading { justify-content: space-between; }
    .task, .history-entry { display: grid; gap: 8px; padding-block: 14px; border-bottom: 1px solid var(--pi-border-muted); }
    .outcome:is([data-status="failed"], [data-status="errored"], [data-status="uncertain"]) { color: var(--pi-danger); }
    .outcome[data-status="completed"] { color: var(--pi-success); }
    .ui-button.task-link { --ui-control-padding: 4px 0; justify-content: flex-start; text-align: start; white-space: normal; color: var(--pi-text); font: inherit; font-weight: 600; width: 100%; height: auto; }
    .meta { color: var(--pi-text-secondary); font-size: 12px; }
    .quiet { color: var(--pi-text-secondary); padding-top: 10px; }
    .overview-report summary { width: fit-content; text-decoration: underline; text-underline-offset: 3px; }
    .overview-report details[open] + .report-preview { display: none; }
    .report-preview, .overview-report .summary { max-inline-size: 70ch; }
    .next { font-variant-numeric: tabular-nums; }
    .execution, .detail-stack { display: grid; gap: 8px; min-width: 0; }
    .run-details > summary { padding-block: 4px; }
    .run-details[open] { padding-inline-start: 12px; border-inline-start: 1px solid var(--pi-border-muted); }
    .outcome { font-size: 12px; font-weight: 500; }
    .run-warning { font-size: 12px; white-space: pre-wrap; }
    .prompt-text { white-space: pre-wrap; overflow-wrap: anywhere; padding-block: 4px 12px; }
    .result .summary { padding-block: 4px 12px; }
    .summary, .diagnostic { white-space: pre-wrap; line-height: 1.5; }
    .diagnostic, code { font: 12px var(--pi-mono, monospace); }
    .error { color: var(--pi-danger); margin-bottom: 16px; }
    .error p { margin-block: 8px; }
    .catalog-warning { margin-block-end: 12px; }
    .conversation { justify-self: start; max-width: 100%; color: var(--pi-text-secondary); text-decoration: underline; text-underline-offset: 3px; padding-block: 4px; line-height: 1.5; }
    .conversation:hover { color: var(--pi-text); }
    .conversation:focus-visible { outline: 2px solid var(--pi-text-secondary); outline-offset: 2px; }
    .history-filters, .pages { display: flex; align-items: end; flex-wrap: wrap; gap: 8px 12px; padding-block: 12px; }
    .history-filters label { display: grid; gap: 4px; color: var(--pi-text-secondary); font-size: 12px; min-inline-size: 0; }
    .history-filters .ui-select { max-inline-size: 100%; border: 1px solid var(--pi-border); border-radius: 6px; color: var(--pi-text); }
    .history-filters input.ui-select { padding-inline-end: 8px; }
    .pages { align-items: center; }
    .archived-tasks { margin-top: 24px; }
    summary { cursor: pointer; padding-block: 10px; font-size: 12px; color: var(--pi-text-secondary); }
    summary:hover { color: var(--pi-text); }
    summary:focus-visible, .view-title:focus-visible { outline: 2px solid var(--pi-text-secondary); outline-offset: 2px; }
    .technical .detail-stack { padding-block: 4px 12px; }
    .detail-heading { margin-block: 20px 24px; }
    .detail-heading h2 { font-size: 18px; line-height: 1.4; margin-bottom: 8px; }
    footer { display: grid; justify-items: start; gap: 12px; margin-top: 24px; }
    .guidance p { padding-bottom: 12px; }
    .empty { padding-block: 8px 16px; }
    .empty p { margin-top: 10px; }
  `;
}

export function definePanel(): void { if (!customElements.get(panelTag)) customElements.define(panelTag, ScheduledTasksPanel); }

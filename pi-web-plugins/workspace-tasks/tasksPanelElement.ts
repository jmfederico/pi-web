import type { StylesheetIntegrationCapabilityV1, WorkspacePanelContextV6 } from "@jmfederico/pi-web/plugin-api";
import { TASKS_CONFIG_PATH, type WorkspaceTask } from "./config.js";
import { runWorkspaceTaskInTerminal } from "./taskRunner.js";
import { loadWorkspaceTasksConfig, type WorkspaceTasksConfigLoadResult } from "./workspaceTasksClient.js";
import type { TasksLocalization } from "./tasksLocalization.js";

export const tasksPanelTagName = "pi-web-workspace-tasks-panel";

const configChangedEvent = "pi-web-workspace-tasks-config-changed";

type ConfigState =
  | { kind: "loading" }
  | WorkspaceTasksConfigLoadResult;

interface TaskStatus {
  kind: "info" | "success" | "error";
  message: () => string;
  detail?: string;
}

const configCache = new Map<string, ConfigState>();
const latestReads = new Map<string, symbol>();

export function defineTasksPanelElement(): void {
  if (!customElements.get(tasksPanelTagName)) customElements.define(tasksPanelTagName, PiWebTasksPanel);
}

export function tasksPanelBadge(context: WorkspacePanelContextV6): string | undefined {
  const state = getCachedWorkspaceConfig(context);
  return state?.kind === "unavailable" ? "!" : undefined;
}

export class PiWebTasksPanel extends HTMLElement {
  private translationsValue: TasksLocalization | undefined;
  private releaseLocalization: (() => void) | undefined;

  set translations(value: TasksLocalization | undefined) {
    if (value === this.translationsValue) return;
    this.releaseLocalization?.();
    this.releaseLocalization = undefined;
    this.translationsValue = value;
    if (this.isConnected) this.subscribeLocalization();
    this.render();
  }

  private subscribeLocalization(): void {
    this.releaseLocalization ??= this.translationsValue?.localization.subscribe(() => { this.render(); });
  }

  private get messages(): TasksLocalization["messages"] {
    if (this.translationsValue === undefined) throw new Error("Tasks panel localization has not been initialized");
    return this.translationsValue.messages;
  }

  private integration: StylesheetIntegrationCapabilityV1 | undefined;
  private releaseStyles: (() => void) | undefined;

  set stylesheetIntegration(value: StylesheetIntegrationCapabilityV1 | undefined) {
    if (value === this.integration) return;
    this.releaseStyles?.();
    this.releaseStyles = undefined;
    this.integration = value;
    if (this.isConnected) this.releaseStyles = value?.registerRoot(this.root, { sharedUi: true });
  }

  private contextValue: WorkspacePanelContextV6 | undefined;
  private watchedMount: AbortSignal | undefined;
  private runningTaskId: string | undefined;
  private status: TaskStatus | undefined;
  private readonly root: ShadowRoot;
  private readonly localStyle = document.createElement("style");
  private readonly onConfigChanged = () => {
    this.render();
  };

  constructor() {
    super();
    this.root = this.attachShadow({ mode: "open" });
    this.localStyle.textContent = taskStyles();
    this.root.append(this.localStyle);
  }

  private setContent(markup: string): void {
    const template = document.createElement("template");
    template.innerHTML = markup;
    this.root.replaceChildren(this.localStyle, template.content);
  }

  set context(value: WorkspacePanelContextV6 | undefined) {
    const previousKey = this.contextValue === undefined ? undefined : cacheKeyForContext(this.contextValue);
    const nextKey = value === undefined ? undefined : cacheKeyForContext(value);
    const terminalChanged = (this.contextValue?.helpers.terminal === undefined) !== (value?.helpers.terminal === undefined);
    this.contextValue = value;
    if (value !== undefined) this.watchConfig(value);
    // Parent app updates should not rebuild this shadow DOM for the same workspace:
    // doing so resets the mobile scroll position and can replace buttons mid-click.
    if (previousKey === nextKey) {
      if (terminalChanged) this.render();
      return;
    }
    this.runningTaskId = undefined;
    this.status = undefined;
    this.render();
  }

  connectedCallback(): void {
    this.subscribeLocalization();
    this.releaseStyles ??= this.integration?.registerRoot(this.root, { sharedUi: true });
    window.addEventListener(configChangedEvent, this.onConfigChanged);
    this.render();
  }

  disconnectedCallback(): void {
    this.releaseLocalization?.();
    this.releaseLocalization = undefined;
    this.releaseStyles?.();
    this.releaseStyles = undefined;
    window.removeEventListener(configChangedEvent, this.onConfigChanged);
  }

  private render(): void {
    if (this.translationsValue === undefined) return;
    const context = this.contextValue;
    if (context === undefined) {
      this.setContent(`<section class="empty">${escapeHtml(this.messages.t("selectWorkspace"))}</section>`);
      return;
    }

    const state = getOrLoadWorkspaceConfig(context);
    this.setContent(`
      <section class="ui-toolbar toolbar">
        <strong class="ui-toolbar-title toolbar-title">${escapeHtml(this.messages.t("workspaceTasks"))}</strong>
        <span class="ui-toolbar-group">
          <button type="button" class="ui-button" data-refresh-config ${state.kind === "loading" ? "disabled" : ""}>${escapeHtml(this.messages.t("refresh"))}</button>
          <button type="button" class="ui-button" data-open-terminal ${context.helpers.terminal === undefined ? "disabled" : ""}>${escapeHtml(this.messages.t("openTerminal"))}</button>
        </span>
      </section>
      ${this.renderStatus()}
      <section class="viewer tasks-viewer">
        ${this.renderConfigState(state)}
      </section>
    `);

    this.root.querySelector("button[data-refresh-config]")?.addEventListener("click", () => {
      void this.refreshConfig(context);
    });

    for (const button of this.root.querySelectorAll<HTMLButtonElement>("button[data-task-id]")) {
      if (context.helpers.terminal === undefined) button.disabled = true;
      button.addEventListener("click", () => {
        void this.dispatchTaskById(context, button.getAttribute("data-task-id"));
      });
    }

    this.root.querySelector("button[data-open-terminal]")?.addEventListener("click", () => {
      this.openWorkspaceTerminal();
    });
  }

  /** Pick up edits to the task list, by the user or an agent, once per panel mount. */
  private watchConfig({ helpers }: WorkspacePanelContextV6): void {
    if (helpers.mountSignal === undefined || helpers.mountSignal === this.watchedMount) return;
    this.watchedMount = helpers.mountSignal;
    helpers.onWorkspaceInvalidation(() => this.reloadChangedConfig(), { signal: helpers.mountSignal });
  }

  /** Quiet: an unrelated file change must not flash a loading state or rebuild the buttons. */
  private async reloadChangedConfig(): Promise<void> {
    const context = this.contextValue;
    if (context === undefined) return;
    const cached = getCachedWorkspaceConfig(context);
    if (cached === undefined) return;
    if (cached.kind === "loading") {
      // The read in progress may predate this change. Supersede it rather than cache what it finds.
      configCache.set(cacheKeyForContext(context), { kind: "loading" });
      await refreshWorkspaceConfig(context);
      return;
    }
    // Panels of one workspace share the cache, so the newest read wins even over a retired panel's.
    const read = Symbol("read");
    latestReads.set(cacheKeyForContext(context), read);
    const state = await readWorkspaceConfig(context);
    if (latestReads.get(cacheKeyForContext(context)) !== read || !this.isCurrentContext(context) || getCachedWorkspaceConfig(context) !== cached
      || JSON.stringify(state) === JSON.stringify(cached)) return;
    publishWorkspaceConfig(context, state);
  }

  private dispatchTaskById(context: WorkspacePanelContextV6, taskId: string | null): Promise<void> {
    if (!this.isCurrentContext(context)) return Promise.resolve();
    const task = taskFromConfigState(getCachedWorkspaceConfig(context), taskId);
    if (task === undefined) {
      this.status = { kind: "error", message: () => this.messages.t("taskGone") };
      this.render();
      return Promise.resolve();
    }
    return this.dispatchTask(context, task);
  }

  private isCurrentContext(context: WorkspacePanelContextV6): boolean {
    return this.contextValue !== undefined && cacheKeyForContext(this.contextValue) === cacheKeyForContext(context);
  }

  private renderConfigState(state: ConfigState): string {
    if (state.kind === "loading") return `<p class="muted">${escapeHtml(this.messages.t("loading", { path: TASKS_CONFIG_PATH }))}</p>`;
    if (state.kind === "missing") return `<div class="empty-state"><strong>${escapeHtml(this.messages.t("missing"))}</strong><p>${escapeHtml(this.messages.t("missingHint", { path: TASKS_CONFIG_PATH }))}</p></div>`;
    if (state.kind === "unavailable") return `<div class="status error"><strong>${escapeHtml(this.messages.t("unavailable"))}</strong><p>${escapeHtml(this.messages.t("refreshHint", { path: TASKS_CONFIG_PATH }))}</p><pre>${escapeHtml(this.translationsValue?.loadIssue(state.detail))}</pre></div>`;

    if (state.config.tasks.length === 0) return `<p class="muted">${escapeHtml(this.messages.t("empty", { path: state.path }))}</p>`;
    return `
      <p class="muted">${escapeHtml(this.messages.t("instructions", { path: state.path }))}</p>
      ${renderTaskGroups(state.config.tasks, this.runningTaskId, this.messages)}
    `;
  }

  private renderStatus(): string {
    if (this.status === undefined) return "";
    const detail = this.status.detail === undefined ? "" : `<pre>${escapeHtml(this.status.detail)}</pre>`;
    return `<div class="status panel-status ${escapeAttr(this.status.kind)}">${escapeHtml(this.status.message())}${detail}</div>`;
  }

  private async refreshConfig(context: WorkspacePanelContextV6): Promise<void> {
    this.status = { kind: "info", message: () => this.messages.t("refreshing", { path: TASKS_CONFIG_PATH }) };
    configCache.set(cacheKeyForContext(context), { kind: "loading" });
    this.render();

    const state = await refreshWorkspaceConfig(context);
    if (context.helpers.signal.aborted || !this.isCurrentContext(context)) return;
    this.status = state.kind === "loaded"
      ? { kind: "success", message: () => this.messages.t("loaded", { count: state.config.tasks.length }) }
      : undefined;
    this.render();
  }

  private async dispatchTask(context: WorkspacePanelContextV6, task: WorkspaceTask): Promise<void> {
    const terminal = context.helpers.terminal;
    if (terminal === undefined) return;
    if (this.runningTaskId !== undefined) {
      this.status = { kind: "info", message: () => this.messages.t("busy") };
      this.render();
      return;
    }
    if (task.confirm && !window.confirm(this.messages.t("confirm", { title: task.title, command: task.command }))) {
      this.status = { kind: "info", message: () => this.messages.t("cancelled", { title: task.title }) };
      this.render();
      return;
    }

    this.runningTaskId = task.id;
    this.status = { kind: "info", message: () => this.messages.t("starting", { title: task.title }) };
    this.render();

    try {
      const handle = await runWorkspaceTaskInTerminal(terminal, task);
      if (!this.isCurrentContext(context)) return;
      this.status = {
        kind: "success",
        message: () => this.messages.t("started", { title: handle.run.title }),
        detail: task.command,
      };
      this.runningTaskId = undefined;
      this.render();
    } catch (error) {
      if (!this.isCurrentContext(context)) return;
      this.runningTaskId = undefined;
      this.status = { kind: "error", message: () => error instanceof Error ? error.message : String(error) };
      this.render();
    }
  }

  private openWorkspaceTerminal(terminalId?: string): void {
    const context = this.contextValue;
    if (context?.helpers.terminal === undefined) {
      this.status = { kind: "error", message: () => this.messages.t("selectTerminal") };
      this.render();
      return;
    }
    if (terminalId === undefined) context.helpers.terminal.open();
    else context.helpers.terminal.open({ terminalId });
  }
}

function getCachedWorkspaceConfig(context: WorkspacePanelContextV6): ConfigState | undefined {
  return configCache.get(cacheKeyForContext(context));
}

function getOrLoadWorkspaceConfig(context: WorkspacePanelContextV6): ConfigState {
  const cached = getCachedWorkspaceConfig(context);
  if (cached !== undefined) return cached;

  const loading: ConfigState = { kind: "loading" };
  configCache.set(cacheKeyForContext(context), loading);
  void refreshWorkspaceConfig(context);
  return loading;
}

function readWorkspaceConfig(context: WorkspacePanelContextV6): Promise<ConfigState> {
  return loadWorkspaceTasksConfig(context.helpers.files).catch((error: unknown): ConfigState => ({
    kind: "unavailable",
    detail: { kind: "unexpected", error: error instanceof Error ? error.message : String(error) },
  }));
}

function publishWorkspaceConfig(context: WorkspacePanelContextV6, state: ConfigState): void {
  configCache.set(cacheKeyForContext(context), state);
  context.helpers.requestRender();
  window.dispatchEvent(new Event(configChangedEvent));
}

async function refreshWorkspaceConfig(context: WorkspacePanelContextV6): Promise<ConfigState> {
  const key = cacheKeyForContext(context);
  const loading = configCache.get(key);
  const state = await readWorkspaceConfig(context);
  if (configCache.get(key) !== loading) return configCache.get(key) ?? state;
  if (context.helpers.signal.aborted) {
    configCache.delete(key);
    return state;
  }
  publishWorkspaceConfig(context, state);
  return state;
}

function cacheKeyForContext(context: WorkspacePanelContextV6): string {
  return `${context.machine.id}:${context.workspace.projectId}:${context.workspace.id}`;
}

function renderTaskGroups(tasks: WorkspaceTask[], runningTaskId: string | undefined, messages: TasksLocalization["messages"]): string {
  return `<div class="tasks">${groupTasks(tasks).map((group) => renderTaskGroup(group, runningTaskId, messages)).join("")}</div>`;
}

function groupTasks(tasks: WorkspaceTask[]): { title: string | undefined; tasks: WorkspaceTask[] }[] {
  const groups: { title: string | undefined; tasks: WorkspaceTask[] }[] = [];
  for (const task of tasks) {
    const title = task.group;
    let group = groups.find((candidate) => candidate.title === title);
    if (group === undefined) {
      group = { title, tasks: [] };
      groups.push(group);
    }
    group.tasks.push(task);
  }
  return groups;
}

function renderTaskGroup(group: { title: string | undefined; tasks: WorkspaceTask[] }, runningTaskId: string | undefined, messages: TasksLocalization["messages"]): string {
  const title = group.title === undefined ? "" : `<h3>${escapeHtml(group.title)}</h3>`;
  return `<section class="task-group">${title}${group.tasks.map((task) => renderTask(task, runningTaskId, messages)).join("")}</section>`;
}

function renderTask(task: WorkspaceTask, runningTaskId: string | undefined, messages: TasksLocalization["messages"]): string {
  const running = runningTaskId === task.id;
  const disabled = runningTaskId !== undefined;
  const description = task.description === undefined ? "" : `<span>${escapeHtml(task.description)}</span>`;
  return `
    <article class="task-card">
      <div class="task-copy">
        <strong>${escapeHtml(task.title)}</strong>
        ${description}
        <code>${escapeHtml(task.command)}</code>
      </div>
      <button type="button" class="ui-button ui-button--primary" data-task-id="${escapeAttr(task.id)}" ${disabled ? "disabled" : ""}>${escapeHtml(running ? messages.t("dispatching") : messages.t("run"))}</button>
    </article>
  `;
}

function taskFromConfigState(state: ConfigState | undefined, taskId: string | null): WorkspaceTask | undefined {
  if (state?.kind !== "loaded" || taskId === null) return undefined;
  return state.config.tasks.find((task) => task.id === taskId);
}

function taskStyles(): string {
  return `
      :host { display: contents; }
      .toolbar-title { padding-inline: 10px; }
      .viewer { box-sizing: border-box; min-height: 0; overflow: auto; padding: 12px; }
      .tasks-viewer { display: grid; align-content: start; gap: 12px; }
      .tasks { display: grid; gap: 14px; }
      .task-group { display: grid; gap: 10px; }
      .task-group h3 { margin: 4px 0 0; color: var(--pi-text-secondary); font-size: 13px; text-transform: uppercase; letter-spacing: 0.04em; }
      .task-card { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 12px; align-items: center; border: 1px solid var(--pi-border); border-radius: 10px; background: var(--pi-surface); padding: 12px; }
      .task-copy { display: grid; min-width: 0; gap: 5px; }
      .task-copy span, .muted { color: var(--pi-muted); }
      code, pre { border: 1px solid var(--pi-border-muted); border-radius: 6px; background: var(--pi-bg); color: var(--pi-text-secondary); font: 12px var(--pi-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace); }
      code { overflow: auto; padding: 5px 7px; white-space: nowrap; }
      pre { margin: 8px 0 0; overflow: auto; padding: 8px; white-space: pre-wrap; }
      .empty-state { border: 1px dashed var(--pi-border-muted); border-radius: 8px; color: var(--pi-muted); padding: 12px; }
      .empty-state p { margin: 6px 0 0; }
      .panel-status { margin: 12px 12px 0; }
      .status { border: 1px solid var(--pi-border); border-radius: 8px; padding: 10px; }
      .status.info { border-color: var(--pi-accent-border); background: var(--pi-bg-overlay-soft); }
      .status.success { border-color: var(--pi-success-border); background: var(--pi-success-surface); color: var(--pi-success); }
      .status.error { border-color: var(--pi-danger); color: var(--pi-danger); }
      .empty { padding: 16px; color: var(--pi-muted); }
      @media (max-width: 760px) {
        .task-card { grid-template-columns: 1fr; }
        .task-card button { justify-self: start; }
      }
  `;
}

function escapeHtml(value: unknown): string {
  return String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function escapeAttr(value: unknown): string {
  return escapeHtml(value).replaceAll('"', "&quot;");
}

import type { WorkspacePanelNavigationV1 } from "@jmfederico/pi-web/plugin-api";
import { EXECUTION_STATUSES, type ExecutionStatus } from "../executionStatus.js";

export const taskScopes = ["all", "project", "workspace"] as const;
export type TaskScope = typeof taskScopes[number];
export type ListView = "overview" | "history";
export type View = ListView | "task";
export interface HistoryFilters { from: string; through: string; status: ExecutionStatus | "" }
export interface HistoryPosition { filters: HistoryFilters; offset: number }

export interface DashboardPosition {
  view: View;
  scope: TaskScope;
  taskId: string | undefined;
  taskOrigin: ListView;
  allRuns: HistoryPosition;
  taskRuns: HistoryPosition;
}

function readDate(value: string | readonly string[] | undefined): string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) return "";
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? value : "";
}

export function readDashboardPosition(query: WorkspacePanelNavigationV1["query"]): DashboardPosition {
  const task = query["task"];
  const taskId = query["page"] === "task" && typeof task === "string" && task.trim() !== "" ? task : undefined;
  const readHistory = (prefix: string): HistoryPosition => {
    const rawOffset = query[`${prefix}offset`];
    const offset = typeof rawOffset === "string" && /^\d+$/u.test(rawOffset) ? Number(rawOffset) : 0;
    return {
      offset: Number.isSafeInteger(offset) ? offset : 0,
      filters: {
        from: readDate(query[`${prefix}from`]),
        through: readDate(query[`${prefix}through`]),
        status: EXECUTION_STATUSES.find((status) => status === query[`${prefix}status`]) ?? "",
      },
    };
  };
  return {
    view: taskId !== undefined ? "task" : query["page"] === "history" ? "history" : "overview",
    scope: taskScopes.find((scope) => scope === query["scope"]) ?? "all",
    taskId,
    taskOrigin: taskId !== undefined && query["origin"] === "history" ? "history" : "overview",
    allRuns: readHistory(""),
    taskRuns: readHistory("task-"),
  };
}

export function dashboardQuery(position: DashboardPosition) {
  const { view, scope, taskId, taskOrigin, allRuns, taskRuns } = position;
  return {
    page: view === "overview" ? null : view,
    scope: scope === "all" ? null : scope,
    task: view === "task" ? taskId : null,
    origin: view === "task" && taskOrigin === "history" ? taskOrigin : null,
    offset: allRuns.offset || null,
    from: allRuns.filters.from || null,
    through: allRuns.filters.through || null,
    status: allRuns.filters.status || null,
    "task-offset": view === "task" ? taskRuns.offset || null : null,
    "task-from": view === "task" ? taskRuns.filters.from || null : null,
    "task-through": view === "task" ? taskRuns.filters.through || null : null,
    "task-status": view === "task" ? taskRuns.filters.status || null : null,
  };
}

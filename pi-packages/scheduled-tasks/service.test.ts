import { afterEach, expect, it, vi } from "vitest";
import { TaskScheduler } from "./scheduler.js";
import { TaskService } from "./service.js";
import { TaskStore } from "./store.js";

const NOW = "2030-01-01T00:00:00.000Z";
const stores: TaskStore[] = [];
afterEach(() => { for (const store of stores.splice(0)) store.close(); });

function fixture() {
  const store = TaskStore.open(":memory:");
  stores.push(store);
  const scheduler = new TaskScheduler(store, { dispatch: () => Promise.reject(new Error("Unused")) }, () => NOW, vi.fn());
  const service = new TaskService(store, scheduler, () => Promise.resolve(), "UTC", () => NOW, {
    version: 1,
    projects: { list: () => Promise.resolve([]), get: () => Promise.reject(new Error("Unused")) },
    workspaces: { list: () => Promise.resolve([]), get: () => Promise.reject(new Error("Unused")) },
    sessions: { list: () => Promise.resolve([]), get: () => Promise.reject(new Error("Unused")) },
  });
  return { service, store };
}

it("filters saved run targets, date and outcome before paging, and pins new insertions out of older pages", async () => {
  const { service, store } = fixture();
  const definition = { name: "Work", projectId: "p", workspaceId: "w", prompt: "Do work",
    timezone: "UTC", schedule: { kind: "once" as const, at: NOW }, contextPaths: [] };
  const task = store.create(definition, NOW);
  const launch = (taskId: string, at: string, status: "failed" | "dispatching" = "failed") => {
    const execution = store.claim(taskId, "manual", at);
    if (!execution) throw new Error("Missing execution");
    if (status === "failed") store.dispatchProblem(execution.id, "Rejected", true);
    return execution.id;
  };
  const start = "2030-01-02T00:00:00.000Z";
  const end = "2030-01-04T00:00:00.000Z";
  launch(task.id, NOW);
  const older = launch(task.id, start);
  const latest = launch(task.id, "2030-01-03T00:00:00.000Z");
  launch(task.id, start, "dispatching");
  launch(task.id, end);
  const sameWorkspaceId = store.create({ ...definition, projectId: "other" }, NOW);
  launch(sameWorkspaceId.id, start);
  store.update(task.id, task.revision, { ...definition, workspaceId: "moved" }, NOW);
  launch(task.id, start);
  const filters = { projectId: "p", workspaceId: "w", from: start, before: end, status: "failed", limit: 1 };
  const first = await service.request("history", filters);
  expect(first).toMatchObject({ executions: [{ id: latest }], nextOffset: 1 });
  if (typeof first !== "object" || first === null || !("snapshot" in first)) throw new Error("Missing history snapshot");
  const lateTask = store.create(definition, NOW);
  const recent = launch(lateTask.id, start);
  await expect(service.request("history", filters)).resolves.toMatchObject({ executions: [{ id: recent }] });
  await expect(service.request("history", { ...filters, offset: 1, snapshot: first.snapshot }))
    .resolves.toMatchObject({ executions: [{ id: older }], nextOffset: null });
  await expect(service.request("history", { ...filters, status: "unknown" })).rejects.toThrow("Invalid execution status");
  await expect(service.request("history", { ...filters, from: end })).rejects.toThrow("Invalid history date range");
});

it("returns the attention count as a bare integer and rejects request fields", async () => {
  const { service, store } = fixture();
  const task = store.create({ name: "Work", projectId: "p", workspaceId: "w", prompt: "Do work",
    timezone: "UTC", schedule: { kind: "once", at: NOW }, contextPaths: [] }, NOW);
  const execution = store.claim(task.id, "manual", NOW);
  if (execution === null) throw new Error("Missing execution");
  store.dispatchProblem(execution.id, "Rejected", true);
  await expect(service.request("attentionCount", {})).resolves.toBe(1);
  await expect(service.request("attentionCount", { taskId: task.id })).rejects.toThrow("Unexpected input field");
});

it("accepts overrides through create/update and exposes requested/effective selections and notices in summaries", async () => {
  const { service, store } = fixture();
  const definition = { name: "Work", projectId: "project", workspaceId: "workspace", prompt: "Do work",
    schedule: { kind: "once", at: NOW }, model: "provider/requested", thinkingLevel: "max" };
  await expect(service.request("create", definition)).resolves.toMatchObject({ model: "provider/requested", thinkingLevel: "max" });
  const task = store.listTasks()[0];
  if (task === undefined) throw new Error("Missing task");
  const execution = store.claim(task.id, "manual", NOW);
  if (execution === null) throw new Error("Missing execution");
  store.confirmDispatch(execution.id, "session", { model: "provider/default", thinkingLevel: "high",
    notices: ["Default model selected"] });
  await expect(service.request("overview", {})).resolves.toMatchObject({ tasks: [{ model: "provider/requested", thinkingLevel: "max",
    latestExecution: { model: "provider/default", thinkingLevel: "high", notices: ["Default model selected"] } }] });
  await expect(service.request("history", {})).resolves.toMatchObject({ executions: [{ task: { model: "provider/requested" },
    model: "provider/default", notices: ["Default model selected"] }] });
  for (const overrides of [{ model: "" }, { model: null }, { thinkingLevel: "invalid" }, { thinkingLevel: null }]) {
    await expect(service.request("create", { ...definition, ...overrides })).rejects.toThrow();
  }
  const defaults: { model?: string; thinkingLevel?: string } = { ...definition };
  delete defaults.model;
  delete defaults.thinkingLevel;
  await service.request("update", { taskId: task.id, revision: 1, definition: defaults });
  expect(store.task(task.id)).not.toHaveProperty("model");
  expect(store.task(task.id)).not.toHaveProperty("thinkingLevel");
});

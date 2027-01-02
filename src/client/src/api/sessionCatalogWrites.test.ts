// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { createPluginSessionLifecycle } from "../plugins/sessionLifecycle";
import { sessionsApi } from "./clients";
import { observeSessionCatalogWrites } from "./sessionCatalogWrites";

const session = { id: "session", cwd: "/repo" };
const target = { projectId: "project", workspaceId: "workspace", sessionId: session.id };
let stop: (() => void) | undefined;

afterEach(() => {
  stop?.();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function respond(status: number, body: unknown = {}) {
  vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response(JSON.stringify(body), { status }))));
}

function observe() {
  const listener = vi.fn();
  stop = observeSessionCatalogWrites(listener);
  return listener;
}

it("announces a host write and a v6 plugin write for their own machine once they settle", async () => {
  const listener = observe();
  respond(200, { archived: true });
  const pending = sessionsApi.archive(session, "remote");
  expect(listener).not.toHaveBeenCalled();
  await pending;
  respond(200, { sessionId: session.id, archived: true, pinned: false });
  await createPluginSessionLifecycle("remote").archive(target);
  expect(listener.mock.calls).toEqual([
    ["remote", { sessionId: session.id, cwds: [session.cwd] }],
    ["remote", { sessionId: session.id, workspace: { projectId: target.projectId, workspaceId: target.workspaceId } }],
  ]);
});

it("announces failed writes too, because part of the work can have been saved", async () => {
  const listener = observe();
  respond(500, { error: "Archived 1 of 2 sessions" });
  await expect(sessionsApi.archiveWithDescendants(session)).rejects.toThrow("Archived 1 of 2 sessions");
  await expect(createPluginSessionLifecycle("local").restore(target)).rejects.toThrow();
  expect(listener.mock.calls).toEqual([
    ["local", { cwds: [session.cwd] }],
    ["local", { sessionId: session.id, workspace: { projectId: target.projectId, workspaceId: target.workspaceId } }],
  ]);
});

it("ignores reads and writes that were never sent", async () => {
  const listener = observe();
  respond(200, []);
  await sessionsApi.sessions(session.cwd);
  respond(200, { sessionId: session.id, archived: false, pinned: false });
  await createPluginSessionLifecycle("local").get(target);
  await expect(createPluginSessionLifecycle("local", AbortSignal.abort()).archive(target)).rejects.toMatchObject({ name: "AbortError" });
  expect(listener).not.toHaveBeenCalled();
});

it("keeps the write's result when a listener throws", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  stop = observeSessionCatalogWrites(() => { throw new Error("Broken listener"); });
  respond(200, { archived: true });
  await expect(sessionsApi.archive(session)).resolves.toMatchObject({ archived: true });
});

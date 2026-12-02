import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PiWebConfigValues, TerminalCommandRun, Workspace } from "../../../shared/apiTypes";
import { configApi, filesApi, machinesApi, noticesApi, piPackagesApi, piWebApi, pluginsApi, SessionTreeForkUnavailableError, sessionsApi, workspacesApi } from "./clients";

const workspace: Workspace = {
  id: "w/1",
  projectId: "p 1",
  path: "/repo",
  label: "repo",
  isMain: true,
  effectiveConfig: {},
};

function piWebStatusResponse() {
  return {
    packageName: "@jmfederico/pi-web",
    generatedAt: "now",
    components: {
      web: { component: "web", label: "PI WEB", available: true, stale: false },
      sessiond: { component: "sessiond", label: "PI WEB Session Daemon", available: true, stale: false },
    },
    release: { packageName: "@jmfederico/pi-web", updateAvailable: false },
    commands: {},
    messages: [],
  };
}

const commandRun: TerminalCommandRun = {
  id: "run1",
  origin: "core",
  projectId: workspace.projectId,
  workspaceId: workspace.id,
  terminalId: "t1",
  title: "Build",
  command: "npm test",
  status: "running",
  createdAt: "2026-05-25T00:00:00.000Z",
  metadata: {},
};

beforeEach(() => {
  vi.stubGlobal("document", { baseURI: "https://pi.example.test/" });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("machine-scoped runtime API", () => {
  it("starts and controls a scoped MCP auth flow with encoded identifiers", async () => {
    const flow = { flowId: "flow /1", target: "mcp", providerId: "mcp", providerName: "MCP server", status: "running", progress: [] };
    const fetchMock = stubSequenceFetch(Array.from({ length: 4 }, () => jsonResponse(flow)));
    const session = { id: "session /1", cwd: "/repo" };
    await sessionsApi.startMcpAuth(session, "login", "remote a", "Budgeter");
    await sessionsApi.mcpAuthFlow(flow.flowId, "remote a");
    await sessionsApi.respondMcpAuthFlow(flow.flowId, "request-1", "http://localhost/callback?code=abc", "remote a");
    await sessionsApi.cancelMcpAuthFlow(flow.flowId, "remote a");
    expect(fetchMock.mock.calls.map((call) => call[0])).toEqual([
      "https://pi.example.test/api/machines/remote%20a/sessions/session%20%2F1/mcp/auth",
      "https://pi.example.test/api/machines/remote%20a/auth/mcp/flow%20%2F1",
      "https://pi.example.test/api/machines/remote%20a/auth/mcp/flow%20%2F1/respond",
      "https://pi.example.test/api/machines/remote%20a/auth/mcp/flow%20%2F1/cancel",
    ]);
    expect(JSON.parse(requestBody(fetchCall(fetchMock, 0)[1]))).toEqual({ cwd: "/repo", mode: "login", serverName: "Budgeter" });
    expect(JSON.parse(requestBody(fetchCall(fetchMock, 2)[1]))).toEqual({ requestId: "request-1", value: "http://localhost/callback?code=abc" });
  });

  it("lists MCP authentication candidates for the exact session and machine", async () => {
    const response = { servers: [{ name: "Budgeter", description: "connected" }] };
    const fetchMock = stubJsonFetch(response);
    await expect(sessionsApi.mcpAuthServers({ id: "session /1", cwd: "/work repo" }, "remote a")).resolves.toEqual(response);
    expect(fetchCall(fetchMock, 0)[0]).toBe("https://pi.example.test/api/machines/remote%20a/sessions/session%20%2F1/mcp/auth/servers?cwd=%2Fwork+repo");
  });

  it("reads scoped notices and dismisses them through the selected machine route", async () => {
    const snapshot = {
      daemonInstanceId: "daemon-a",
      revision: 1,
      notices: [{
        id: "notice-1",
        severity: "warning",
        message: "Remote warning",
        createdAt: "2026-08-01T00:00:00.000Z",
        source: "plugin:remote",
        scope: { projectId: "project-1" },
        context: { projectId: "metadata-only" },
      }],
    };
    const fetchMock = stubSequenceFetch([jsonResponse(snapshot), jsonResponse({ ...snapshot, revision: 2, notices: [] })]);

    await expect(noticesApi.snapshot("remote a")).resolves.toEqual(snapshot);
    await noticesApi.dismiss("remote a", "daemon-a", "notice-1");

    expect(fetchMock.mock.calls.map((call) => call[0])).toEqual([
      "https://pi.example.test/api/machines/remote%20a/notices",
      "https://pi.example.test/api/machines/remote%20a/notices/dismiss",
    ]);
    expect(fetchCall(fetchMock, 0)[1]?.cache).toBe("no-store");
    expect(fetchCall(fetchMock, 1)[1]?.method).toBe("POST");
    expect(JSON.parse(requestBody(fetchCall(fetchMock, 1)[1]))).toEqual({ daemonInstanceId: "daemon-a", noticeId: "notice-1" });
  });

  it("reads machine PI WEB status through the gateway route", async () => {
    const fetchMock = stubJsonFetch(piWebStatusResponse());

    await piWebApi.piWebStatus("remote a");

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchCall(fetchMock, 0)[0]).toBe("https://pi.example.test/api/machines/remote%20a/pi-web/status");
  });

  it("requests an uncached update check through the local status route", async () => {
    const fetchMock = stubJsonFetch(piWebStatusResponse());

    await piWebApi.checkForUpdates();

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchCall(fetchMock, 0)[0]).toBe("https://pi.example.test/api/pi-web/status?refresh=1");
    expect(fetchCall(fetchMock, 0)[1]?.cache).toBe("no-store");
  });

  it("requests an uncached update check through the selected machine route", async () => {
    const fetchMock = stubJsonFetch(piWebStatusResponse());

    await piWebApi.checkForUpdates("remote a");

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchCall(fetchMock, 0)[0]).toBe("https://pi.example.test/api/machines/remote%20a/pi-web/status?refresh=1");
    expect(fetchCall(fetchMock, 0)[1]?.cache).toBe("no-store");
  });

  it("reads machine runtime through the gateway route", async () => {
    const response = { machineId: "remote a", ok: true, checkedAt: "now", capabilities: [] };
    const fetchMock = stubSequenceFetch([jsonResponse(response), jsonResponse(response)]);

    await machinesApi.runtime("remote a");
    await machinesApi.runtime("remote a", true);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchCall(fetchMock, 0)[0]).toBe("https://pi.example.test/api/machines/remote%20a/runtime");
    expect(fetchCall(fetchMock, 1)[0]).toBe("https://pi.example.test/api/machines/remote%20a/runtime?refresh=1");
    expect(fetchCall(fetchMock, 1)[1]?.cache).toBe("no-store");
  });
});

describe("settings config and plugin APIs", () => {
  it("updates and resets settings in one PATCH at the gateway or selected machine", async () => {
    const response = { ...piWebConfigResponse({ quietMode: false }), enforcedSettings: { "/host": "PI_WEB_HOST" }, configSources: { "/quietMode": "defaults" }, defaultsConfig: { quietMode: false }, defaultsPath: "/etc/defaults.json" };
    const fetchMock = stubSequenceFetch([jsonResponse(response), jsonResponse(response)]);
    const update = { set: { quietMode: true }, unset: ["/defaultTheme"] };
    await expect(configApi.updateConfig(update)).resolves.toEqual(response);
    await configApi.updateConfig({ unset: ["/uploads"] }, "remote /a");
    expect(fetchMock.mock.calls.map((call) => call[0])).toEqual([
      "https://pi.example.test/api/config", "https://pi.example.test/api/machines/remote%20%2Fa/config",
    ]);
    expect(fetchCall(fetchMock, 0)[1]?.method).toBe("PATCH");
    expect(JSON.parse(requestBody(fetchCall(fetchMock, 0)[1]))).toEqual(update);
    expect(JSON.parse(requestBody(fetchCall(fetchMock, 1)[1]))).toEqual({ unset: ["/uploads"] });
  });
  it("loads naming models through the selected machine under the application base", async () => {
    vi.stubEnv("BASE_URL", "./");
    vi.stubGlobal("document", { baseURI: "https://pi.example.test/nested/" });
    const response = { models: [{ provider: "provider", id: "naming", name: "Naming" }] };
    const fetchMock = stubSequenceFetch([jsonResponse(response), jsonResponse({ models: [] })]);

    await expect(configApi.namingModels("remote /a")).resolves.toEqual(response);
    await expect(configApi.namingModels()).resolves.toEqual({ models: [] });

    expect(fetchMock.mock.calls.map((call) => call[0])).toEqual([
      "https://pi.example.test/nested/api/machines/remote%20%2Fa/models",
      "https://pi.example.test/nested/api/machines/local/models",
    ]);
  });

  it("preserves gateway config and plugin routes by default", async () => {
    const fetchMock = stubSequenceFetch([
      jsonResponse(piWebConfigResponse({ host: "127.0.0.1" })),
      jsonResponse(piWebConfigResponse({ spawnSessions: true })),
      jsonResponse(piWebPluginsResponse()),
    ]);

    await expect(configApi.config()).resolves.toMatchObject({ config: { host: "127.0.0.1" } });
    await expect(configApi.saveConfig({ spawnSessions: true })).resolves.toMatchObject({ config: { spawnSessions: true } });
    await expect(pluginsApi.plugins()).resolves.toEqual(piWebPluginsResponse());

    expect(fetchMock.mock.calls.map((call) => call[0])).toEqual([
      "https://pi.example.test/api/config",
      "https://pi.example.test/api/config",
      "https://pi.example.test/api/plugins",
    ]);
    expect(fetchCall(fetchMock, 1)[1]?.method).toBe("PUT");
    expect(JSON.parse(requestBody(fetchCall(fetchMock, 1)[1]))).toEqual({ config: { spawnSessions: true } });
  });

  it("uses machine-scoped config and plugin routes when a machine id is provided", async () => {
    const fetchMock = stubSequenceFetch([
      jsonResponse(piWebConfigResponse({ spawnSessions: false })),
      jsonResponse(piWebConfigResponse({ spawnSessions: true })),
      jsonResponse(piWebPluginsResponse()),
    ]);

    await expect(configApi.config("remote a")).resolves.toMatchObject({ config: { spawnSessions: false } });
    await expect(configApi.saveConfig({ spawnSessions: true }, "remote a")).resolves.toMatchObject({ config: { spawnSessions: true } });
    await expect(pluginsApi.plugins("remote a")).resolves.toEqual(piWebPluginsResponse());

    expect(fetchMock.mock.calls.map((call) => call[0])).toEqual([
      "https://pi.example.test/api/machines/remote%20a/config",
      "https://pi.example.test/api/machines/remote%20a/config",
      "https://pi.example.test/api/machines/remote%20a/plugins",
    ]);
    expect(fetchCall(fetchMock, 1)[1]?.method).toBe("PUT");
    expect(JSON.parse(requestBody(fetchCall(fetchMock, 1)[1]))).toEqual({ config: { spawnSessions: true } });
  });
});

describe("Pi package API", () => {
  it("preserves the legacy local Pi package-management routes by default", async () => {
    const packages = [{ source: "npm:@acme/tools", scope: "user", filtered: false, installedPath: "/home/test/.pi/packages/tools" }];
    const fetchMock = stubSequenceFetch([
      jsonResponse({ packages }),
      jsonResponse({ action: "install", source: "npm:@acme/new-tools", packages }),
      jsonResponse({ action: "remove", source: "../project-tools", scope: "project", removed: true, packages }),
      jsonResponse({ action: "update", source: "npm:@acme/tools", packages }),
      jsonResponse({ action: "update", packages }),
    ]);

    await expect(piPackagesApi.packages()).resolves.toEqual({ packages });
    await piPackagesApi.install("npm:@acme/new-tools");
    await piPackagesApi.remove("../project-tools", "project");
    await piPackagesApi.update("npm:@acme/tools");
    await piPackagesApi.update();

    expect(fetchMock.mock.calls.map((call) => call[0])).toEqual([
      "https://pi.example.test/api/pi-packages",
      "https://pi.example.test/api/pi-packages/install",
      "https://pi.example.test/api/pi-packages/remove",
      "https://pi.example.test/api/pi-packages/update",
      "https://pi.example.test/api/pi-packages/update",
    ]);
    expect(fetchCall(fetchMock, 1)[1]?.method).toBe("POST");
    expect(JSON.parse(requestBody(fetchCall(fetchMock, 1)[1]))).toEqual({ source: "npm:@acme/new-tools" });
    expect(JSON.parse(requestBody(fetchCall(fetchMock, 2)[1]))).toEqual({ source: "../project-tools", scope: "project" });
    expect(JSON.parse(requestBody(fetchCall(fetchMock, 3)[1]))).toEqual({ source: "npm:@acme/tools" });
    expect(fetchCall(fetchMock, 4)[1]?.body).toBeUndefined();
  });

  it("uses machine-scoped Pi package-management routes when a machine id is provided", async () => {
    const packages = [{ source: "npm:@acme/tools", scope: "user", filtered: false, installedPath: "/home/test/.pi/packages/tools" }];
    const fetchMock = stubSequenceFetch([
      jsonResponse({ packages }),
      jsonResponse({ packages }),
      jsonResponse({ action: "install", source: "npm:@acme/new-tools", packages }),
      jsonResponse({ action: "remove", source: "../project-tools", removed: true, packages }),
      jsonResponse({ action: "update", packages }),
    ]);

    await expect(piPackagesApi.packages("local")).resolves.toEqual({ packages });
    await expect(piPackagesApi.packages("remote a")).resolves.toEqual({ packages });
    await piPackagesApi.install("npm:@acme/new-tools", "remote a");
    await piPackagesApi.remove("../project-tools", undefined, "remote a");
    await piPackagesApi.update(undefined, "remote a");

    expect(fetchMock.mock.calls.map((call) => call[0])).toEqual([
      "https://pi.example.test/api/machines/local/pi-packages",
      "https://pi.example.test/api/machines/remote%20a/pi-packages",
      "https://pi.example.test/api/machines/remote%20a/pi-packages/install",
      "https://pi.example.test/api/machines/remote%20a/pi-packages/remove",
      "https://pi.example.test/api/machines/remote%20a/pi-packages/update",
    ]);
    expect(JSON.parse(requestBody(fetchCall(fetchMock, 2)[1]))).toEqual({ source: "npm:@acme/new-tools" });
    expect(JSON.parse(requestBody(fetchCall(fetchMock, 3)[1]))).toEqual({ source: "../project-tools" });
    expect(fetchCall(fetchMock, 4)[1]?.body).toBeUndefined();
  });
});

describe("session API compatibility", () => {
  it("marks unread through encoded machine and session routes", async () => {
    const snapshot = { catalogId: "catalog-a", catalogRevision: 1, sessions: [] };
    const fetchMock = stubSequenceFetch([jsonResponse(snapshot)]);
    await expect(sessionsApi.markUnread({ id: "s /?", cwd: "/repo" }, "remote a")).resolves.toEqual(snapshot);
    expect(fetchCall(fetchMock, 0)[0]).toBe("https://pi.example.test/api/machines/remote%20a/sessions/s%20%2F%3F/unread");
    expect(fetchCall(fetchMock, 0)[1]?.method).toBe("POST");
    expect(JSON.parse(requestBody(fetchCall(fetchMock, 0)[1]))).toEqual({ cwd: "/repo" });
  });

  it("reads and acknowledges daemon-owned unread state through encoded machine routes", async () => {
    const unread = {
      catalogId: "catalog-a",
      catalogRevision: 1,
      sessions: [{ sessionId: "s /?", cwd: "/repo", completionOrder: 1, completedAt: "2026-07-20T00:00:01.000Z" }],
    };
    const cleared = { catalogId: "catalog-a", catalogRevision: 2, sessions: [] };
    const fetchMock = stubSequenceFetch([jsonResponse(unread), jsonResponse(cleared)]);

    await expect(sessionsApi.unreadCatalog("remote a")).resolves.toEqual(unread);
    await expect(sessionsApi.acknowledgeUnread({ id: "s /?", cwd: "/repo" }, "catalog-a", 1, "remote a")).resolves.toEqual(cleared);

    expect(fetchCall(fetchMock, 0)[0]).toBe("https://pi.example.test/api/machines/remote%20a/sessions/unread");
    expect(fetchCall(fetchMock, 0)[1]?.cache).toBe("no-store");
    expect(fetchCall(fetchMock, 1)[0]).toBe("https://pi.example.test/api/machines/remote%20a/sessions/s%20%2F%3F/unread/acknowledge");
    expect(fetchCall(fetchMock, 1)[1]?.method).toBe("POST");
    expect(JSON.parse(requestBody(fetchCall(fetchMock, 1)[1]))).toEqual({
      cwd: "/repo",
      catalogId: "catalog-a",
      throughCompletionOrder: 1,
    });
  });

  it("posts session cleanup preview and execute requests through the selected machine", async () => {
    const preview = { generatedAt: "2026-06-25T12:00:00.000Z", thresholds: { archiveIdleDays: 7 }, projects: [{ cwd: "/repo", archiveCount: 2, deleteCount: 0 }], totals: { archiveCount: 2, deleteCount: 0 } };
    const executed = { ...preview, archivedSessionIds: ["s1", "s2"], deletedSessionIds: [] };
    const fetchMock = stubSequenceFetch([jsonResponse(preview), jsonResponse(executed)]);

    await expect(sessionsApi.cleanupPreview({ archiveIdleDays: 7, deleteArchivedDays: null }, "remote a")).resolves.toEqual(preview);
    await expect(sessionsApi.cleanup({ archiveIdleDays: 7, projectCwds: ["/repo"] }, "remote a")).resolves.toEqual(executed);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchCall(fetchMock, 0)[0]).toBe("https://pi.example.test/api/machines/remote%20a/sessions/cleanup/preview");
    expect(fetchCall(fetchMock, 0)[1]?.method).toBe("POST");
    expect(JSON.parse(requestBody(fetchCall(fetchMock, 0)[1]))).toEqual({ archiveIdleDays: 7, deleteArchivedDays: null });
    expect(fetchCall(fetchMock, 1)[0]).toBe("https://pi.example.test/api/machines/remote%20a/sessions/cleanup");
    expect(fetchCall(fetchMock, 1)[1]?.method).toBe("POST");
    expect(JSON.parse(requestBody(fetchCall(fetchMock, 1)[1]))).toEqual({ archiveIdleDays: 7, projectCwds: ["/repo"] });
  });

  it("posts bulk session mutation requests through the selected machine", async () => {
    const archived = { archived: true, archivedSessionIds: ["s 1"], failures: [{ sessionId: "s 2", error: "busy" }], generatedAt: "now" };
    const deleted = { deleted: true, deletedSessionIds: ["s 1"], failures: [], generatedAt: "later" };
    const fetchMock = stubSequenceFetch([jsonResponse(archived), jsonResponse(deleted)]);

    await expect(sessionsApi.archiveMany([{ id: "s 1", cwd: "/repo" }, { id: "s 2", cwd: "/repo" }], "remote a")).resolves.toEqual(archived);
    await expect(sessionsApi.deleteArchivedMany([{ id: "s 1", cwd: "/repo" }], "remote a")).resolves.toEqual(deleted);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchCall(fetchMock, 0)[0]).toBe("https://pi.example.test/api/machines/remote%20a/sessions/bulk/archive");
    expect(fetchCall(fetchMock, 0)[1]?.method).toBe("POST");
    expect(JSON.parse(requestBody(fetchCall(fetchMock, 0)[1]))).toEqual({ sessions: [{ id: "s 1", cwd: "/repo" }, { id: "s 2", cwd: "/repo" }] });
    expect(fetchCall(fetchMock, 1)[0]).toBe("https://pi.example.test/api/machines/remote%20a/sessions/bulk/delete-archived");
    expect(fetchCall(fetchMock, 1)[1]?.method).toBe("POST");
    expect(JSON.parse(requestBody(fetchCall(fetchMock, 1)[1]))).toEqual({ sessions: [{ id: "s 1", cwd: "/repo" }] });
  });

  it("carries a create's correlation token in the start request body when one is supplied", async () => {
    const fetchMock = stubSequenceFetch([
      jsonResponse(sessionInfoResponse("s 1")),
      jsonResponse(sessionInfoResponse("s 2")),
    ]);

    await sessionsApi.startSession("/repo", "remote a", "pending-session-3-k2x9");
    await sessionsApi.startSession("/repo", "remote a");

    expect(fetchCall(fetchMock, 0)[0]).toBe("https://pi.example.test/api/machines/remote%20a/sessions");
    expect(JSON.parse(requestBody(fetchCall(fetchMock, 0)[1]))).toEqual({ cwd: "/repo", startupToken: "pending-session-3-k2x9" });
    // The token is optional, so a caller with no row to label sends none rather
    // than an empty one.
    expect(JSON.parse(requestBody(fetchCall(fetchMock, 1)[1]))).toEqual({ cwd: "/repo" });
  });

  it("adds cwd context when session refs include a workspace", async () => {
    const fetchMock = stubJsonFetch({ accepted: true });

    await sessionsApi.prompt({ id: "s 1", cwd: "/repo" }, "hello", undefined, "remote a");

    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchCall(fetchMock, 0);
    expect(url).toBe("https://pi.example.test/api/machines/remote%20a/sessions/s%201/prompt");
    expect(JSON.parse(requestBody(init))).toEqual({ cwd: "/repo", text: "hello" });
  });

  it("clears a session queue through an encoded machine route and parses the returned status", async () => {
    const fetchMock = stubJsonFetch({
      sessionId: "s /?",
      isStreaming: true,
      isCompacting: false,
      isBashRunning: false,
      pendingMessageCount: 0,
      tokens: { input: 3, output: 2, cacheRead: 1, cacheWrite: 0, total: 6 },
      cost: 0.25,
      ignored: "not part of SessionStatus",
    });

    await expect(sessionsApi.clearQueue({ id: "s /?", cwd: "/repo with spaces" }, "remote /?")).resolves.toEqual({
      sessionId: "s /?",
      recentlyActiveElsewhere: false,
      isStreaming: true,
      isCompacting: false,
      isBashRunning: false,
      pendingMessageCount: 0,
      queuedMessages: [],
      tokens: { input: 3, output: 2, cacheRead: 1, cacheWrite: 0, total: 6 },
      cost: 0.25,
    });

    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchCall(fetchMock, 0);
    expect(url).toBe("https://pi.example.test/api/machines/remote%20%2F%3F/sessions/s%20%2F%3F/queue/clear");
    expect(init?.method).toBe("POST");
    expect(JSON.parse(requestBody(init))).toEqual({ cwd: "/repo with spaces" });
  });

  it("serializes queue mutations with their expected snapshot on encoded machine routes", async () => {
    const fetchMock = stubJsonFetch({ sessionId: "s /?", isStreaming: true, isCompacting: false, isBashRunning: false, pendingMessageCount: 0, tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }, cost: 0 });
    const mutation = { action: "toggle" as const, index: 0, expectedQueue: [{ kind: "steer" as const, text: "adjust" }] };
    await sessionsApi.mutateQueuedMessage({ id: "s /?", cwd: "/repo with spaces" }, mutation, "remote /?");
    const [url, init] = fetchCall(fetchMock, 0);
    expect(url).toBe("https://pi.example.test/api/machines/remote%20%2F%3F/sessions/s%20%2F%3F/queue/message");
    expect(init?.method).toBe("POST");
    expect(JSON.parse(requestBody(init))).toEqual({ cwd: "/repo with spaces", ...mutation });
  });

  it("submits question answers and skips through encoded machine routes with ordinary status responses", async () => {
    const wireStatus = { sessionId: "s /?", isStreaming: true, isCompacting: false, isBashRunning: false, pendingMessageCount: 0, tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }, cost: 0 };
    const fetchMock = stubSequenceFetch([jsonResponse(wireStatus), jsonResponse(wireStatus)]);
    const ref = { id: "s /?", cwd: "/repo with spaces" };
    const answers = [{ id: "q1", values: ["pg"] }];

    await expect(sessionsApi.submitAsk(ref, "ask 1", { answers }, "remote /?")).resolves.toMatchObject(wireStatus);
    await expect(sessionsApi.cancelAsk(ref, "ask 1", "remote /?")).resolves.toMatchObject(wireStatus);

    expect(fetchMock.mock.calls.map((call) => call[0])).toEqual([
      "https://pi.example.test/api/machines/remote%20%2F%3F/sessions/s%20%2F%3F/ask/submit",
      "https://pi.example.test/api/machines/remote%20%2F%3F/sessions/s%20%2F%3F/ask/cancel",
    ]);
    expect(JSON.parse(requestBody(fetchCall(fetchMock, 0)[1]))).toEqual({ cwd: ref.cwd, askId: "ask 1", answers });
    expect(JSON.parse(requestBody(fetchCall(fetchMock, 1)[1]))).toEqual({ cwd: ref.cwd, askId: "ask 1" });
  });

  it("answers and cancels extension dialogs through encoded machine routes", async () => {
    const answered = {
      result: "closed",
      outcome: { dialogId: "dialog 1", reason: "answered", answer: true, askedAt: "2026-07-20T00:00:00.000Z", closedAt: "2026-07-20T00:01:00.000Z" },
      sessionStatus: dialogStatusWire(),
    };
    const cancelled = { result: "stale", sessionStatus: dialogStatusWire() };
    const fetchMock = stubSequenceFetch([jsonResponse(answered), jsonResponse(cancelled)]);
    const ref = { id: "s /?", cwd: "/repo with spaces" };

    await expect(sessionsApi.answerDialog(ref, "dialog 1", true, "remote /?")).resolves.toEqual({
      result: "closed",
      outcome: { dialogId: "dialog 1", reason: "answered", answer: true, askedAt: "2026-07-20T00:00:00.000Z", closedAt: "2026-07-20T00:01:00.000Z" },
      sessionStatus: parsedDialogStatus(),
    });
    await expect(sessionsApi.cancelDialog(ref, "dialog 1", "remote /?")).resolves.toEqual({ result: "stale", sessionStatus: parsedDialogStatus() });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [answerUrl, answerInit] = fetchCall(fetchMock, 0);
    expect(answerUrl).toBe("https://pi.example.test/api/machines/remote%20%2F%3F/sessions/s%20%2F%3F/dialogs/answer");
    expect(answerInit?.method).toBe("POST");
    expect(JSON.parse(requestBody(answerInit))).toEqual({ cwd: "/repo with spaces", dialogId: "dialog 1", value: true });
    const [cancelUrl, cancelInit] = fetchCall(fetchMock, 1);
    expect(cancelUrl).toBe("https://pi.example.test/api/machines/remote%20%2F%3F/sessions/s%20%2F%3F/dialogs/cancel");
    expect(cancelInit?.method).toBe("POST");
    expect(JSON.parse(requestBody(cancelInit))).toEqual({ cwd: "/repo with spaces", dialogId: "dialog 1" });
  });

  it("posts exact-entry session tree navigation without retainCheckpoint through an encoded machine route", async () => {
    const fetchMock = stubJsonFetch({ cancelled: false, editorText: "edit this" });
    const navigation = { targetId: "entry /?", expectedLeafId: "leaf-1", summary: { mode: "custom" as const, instructions: "focus on tests" } };

    await expect(sessionsApi.navigateTree({ id: "s /?", cwd: "/repo with spaces" }, navigation, "remote /?")).resolves.toEqual({ cancelled: false, editorText: "edit this" });

    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchCall(fetchMock, 0);
    expect(url).toBe("https://pi.example.test/api/machines/remote%20%2F%3F/sessions/s%20%2F%3F/tree/navigate");
    expect(init?.method).toBe("POST");
    expect(JSON.parse(requestBody(init))).toEqual({ cwd: "/repo with spaces", ...navigation });
  });

  it.each([true, false])("serializes retainCheckpoint=%s for session tree navigation", async (retainCheckpoint) => {
    const fetchMock = stubJsonFetch({ cancelled: false });

    await sessionsApi.navigateTree(
      { id: "s-1", cwd: "/repo" },
      { targetId: "entry-1", expectedLeafId: "leaf-1", summary: { mode: "none" }, retainCheckpoint },
    );

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(JSON.parse(requestBody(fetchCall(fetchMock, 0)[1]))).toEqual({
      cwd: "/repo",
      targetId: "entry-1",
      expectedLeafId: "leaf-1",
      summary: { mode: "none" },
      retainCheckpoint,
    });
  });

  it("keeps session tree navigation under a canonical nested deployment base", async () => {
    vi.stubEnv("BASE_URL", "./");
    vi.stubGlobal("document", { baseURI: "https://pi.example.test/nested/pi-web/" });
    const fetchMock = stubJsonFetch({ cancelled: false });

    await sessionsApi.navigateTree(
      { id: "session /?", cwd: "/nested/repo" },
      { targetId: "entry-1", expectedLeafId: "leaf-1", summary: { mode: "none" } },
      "remote /?",
    );

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchCall(fetchMock, 0)[0]).toBe("https://pi.example.test/nested/pi-web/api/machines/remote%20%2F%3F/sessions/session%20%2F%3F/tree/navigate");
  });

  it("posts exact-entry session tree forks without retainCheckpoint through an encoded machine route", async () => {
    const fetchMock = stubJsonFetch({ cancelled: true });
    const fork = { entryId: "entry /?", expectedLeafId: "leaf-1" };

    await expect(sessionsApi.forkTree({ id: "s /?", cwd: "/repo with spaces" }, fork, "remote /?")).resolves.toEqual({ cancelled: true });

    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchCall(fetchMock, 0);
    expect(url).toBe("https://pi.example.test/api/machines/remote%20%2F%3F/sessions/s%20%2F%3F/tree/fork");
    expect(init?.method).toBe("POST");
    expect(JSON.parse(requestBody(init))).toEqual({ cwd: "/repo with spaces", ...fork });
  });

  it.each([true, false])("serializes retainCheckpoint=%s for session tree forks", async (retainCheckpoint) => {
    const fetchMock = stubJsonFetch({ cancelled: true });

    await sessionsApi.forkTree(
      { id: "s-1", cwd: "/repo" },
      { entryId: "entry-1", expectedLeafId: "leaf-1", retainCheckpoint },
    );

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(JSON.parse(requestBody(fetchCall(fetchMock, 0)[1]))).toEqual({
      cwd: "/repo",
      entryId: "entry-1",
      expectedLeafId: "leaf-1",
      retainCheckpoint,
    });
  });

  it("recognizes an old daemon only from the missing tree/fork route response", async () => {
    stubResponseFetch(new Response(JSON.stringify({
      statusCode: 404,
      error: "Not Found",
      message: "Route POST:/sessions/s-1/tree/fork not found",
    }), { status: 404, headers: { "content-type": "application/json" } }));

    const request = sessionsApi.forkTree({ id: "s-1", cwd: "/repo" }, { entryId: "entry-1", expectedLeafId: "leaf-1" });

    await expect(request).rejects.toBeInstanceOf(SessionTreeForkUnavailableError);
    await expect(request).rejects.toThrow("Restart the session daemon");
  });

  it.each([
    { status: 404, message: "Session not found" },
    { status: 404, message: "Machine not found" },
    { status: 502, message: "Remote machine unavailable" },
  ])("preserves a genuine API error: $message", async ({ status, message }) => {
    stubResponseFetch(new Response(JSON.stringify({ error: message }), {
      status,
      headers: { "content-type": "application/json" },
    }));

    const request = sessionsApi.forkTree({ id: "s-1", cwd: "/repo" }, { entryId: "entry-1", expectedLeafId: "leaf-1" });

    await expect(request).rejects.toThrow(message);
    await expect(request).rejects.not.toBeInstanceOf(SessionTreeForkUnavailableError);
  });

  it("requests reference images in paginated history while preserving reference and legacy inline payloads", async () => {
    vi.stubEnv("BASE_URL", "./");
    vi.stubGlobal("document", { baseURI: "https://pi.example.test/nested/pi-web/" });
    const page = { messages: [{ role: "user", content: [
      { type: "image", mediaId: "a".repeat(64), mimeType: "image/png", byteSize: 3 },
      { type: "image", mimeType: "image/png", data: "QUJD" },
    ] }], start: 5, total: 15 };
    const fetchMock = stubJsonFetch(page);
    await expect(sessionsApi.messages({ id: "s /?", cwd: "/repo with spaces" }, { limit: 10, before: 15 }, "remote /?")).resolves.toEqual(page);
    expect(fetchCall(fetchMock, 0)[0]).toBe("https://pi.example.test/nested/pi-web/api/machines/remote%20%2F%3F/sessions/s%20%2F%3F/messages?cwd=%2Frepo+with+spaces&limit=10&before=15&media=reference");
  });

  it("reads a consistent transcript snapshot through a nested encoded machine route with cwd and limit", async () => {
    vi.stubEnv("BASE_URL", "./");
    vi.stubGlobal("document", { baseURI: "https://pi.example.test/nested/pi-web/" });
    const page = { messages: [{ role: "user", content: "hello", entryId: "entry-1" }], start: 10, total: 11 };
    const partial = { role: "assistant", content: [
      { type: "text", text: "streaming" },
      { type: "image", mediaId: "b".repeat(64), mimeType: "image/png", byteSize: 3 },
    ] };
    const fetchMock = stubJsonFetch({ page, status: dialogStatusWire(), seq: 12, partial });

    await expect(sessionsApi.transcriptSnapshot({ id: "s /?", cwd: "/repo with spaces" }, { limit: 25 }, "remote /?")).resolves.toEqual({
      page, status: parsedDialogStatus(), seq: 12, partial,
    });

    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchCall(fetchMock, 0);
    expect(url).toBe("https://pi.example.test/nested/pi-web/api/machines/remote%20%2F%3F/sessions/s%20%2F%3F/transcript-snapshot?cwd=%2Frepo+with+spaces&limit=25&media=reference");
    expect(init?.method ?? "GET").toBe("GET");
  });

  it.each([undefined, {}])("defaults transcript snapshots to local without an unspecified limit (%j)", async (options) => {
    const fetchMock = stubJsonFetch({ page: { messages: [], start: 0, total: 0 }, status: dialogStatusWire(), seq: 0, partial: null });

    await sessionsApi.transcriptSnapshot({ id: "s-1", cwd: "/repo" }, options);

    expect(fetchCall(fetchMock, 0)[0]).toBe("https://pi.example.test/api/machines/local/sessions/s-1/transcript-snapshot?cwd=%2Frepo&media=reference");
  });

  it("passes transcript cancellation to HTTP without adding transport options to the query", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockReturnValue(new Promise(() => undefined));
    vi.stubGlobal("fetch", fetchMock);
    const controller = new AbortController();
    const pending = sessionsApi.transcriptSnapshot({ id: "s-1", cwd: "/repo" }, { limit: 25, signal: controller.signal, timeoutMs: 1000 });
    controller.abort();
    await expect(pending).rejects.toBe(controller.signal.reason);
    expect(fetchCall(fetchMock, 0)[0]).toBe("https://pi.example.test/api/machines/local/sessions/s-1/transcript-snapshot?cwd=%2Frepo&limit=25&media=reference");
    expect(fetchCall(fetchMock, 0)[1]?.signal?.aborted).toBe(true);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("rejects an incomplete transcript snapshot instead of returning a partial response", async () => {
    stubJsonFetch({ page: { messages: [], start: 0, total: 0 }, status: dialogStatusWire(), seq: 0 });

    await expect(sessionsApi.transcriptSnapshot({ id: "s-1", cwd: "/repo" })).rejects.toThrow("Expected field: partial");
  });

  it("reads a session stream snapshot through an encoded machine route with cwd context", async () => {
    const fetchMock = stubJsonFetch({ seq: 12, partial: { role: "assistant", content: [{ type: "text", text: "streaming" }] } });

    await expect(sessionsApi.streamSnapshot({ id: "s /?", cwd: "/repo with spaces" }, "remote /?")).resolves.toEqual({
      seq: 12,
      partial: { role: "assistant", content: [{ type: "text", text: "streaming" }] },
    });

    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchCall(fetchMock, 0);
    expect(url).toBe("https://pi.example.test/api/machines/remote%20%2F%3F/sessions/s%20%2F%3F/stream-snapshot?cwd=%2Frepo+with+spaces&media=reference");
    expect(init?.method ?? "GET").toBe("GET");
  });

  it("uses encoded selected-session notification routes, cwd queries, and authoritative mutation cutoffs", async () => {
    const notification = { id: "daemon-a:1", message: "notice", truncated: false, severity: "warning", receivedAt: "2026-07-18T00:00:00.000Z", order: 1 };
    const summary = { sessionId: "s /?", cwd: "/repo with spaces", inboxRevision: 1, retainedCount: 1, discardedCount: 0, highestSeverity: "warning" };
    const inbox = { daemonInstanceId: "daemon-a", catalogRevision: 1, summary, notifications: [notification], dismissThrough: { order: 1, overflowWatermark: 0 } };
    const fetchMock = stubSequenceFetch([
      jsonResponse(inbox),
      jsonResponse(inbox),
      jsonResponse(inbox),
    ]);
    const ref = { id: "s /?", cwd: "/repo with spaces" };

    await sessionsApi.notificationInbox(ref, "remote /?");
    await sessionsApi.dismissNotification(ref, "daemon-a", "opaque/id?", "remote /?");
    await sessionsApi.dismissAllNotifications(ref, "daemon-a", { order: 1, overflowWatermark: 7 }, "remote /?");

    expect(fetchMock.mock.calls.map((call) => call[0])).toEqual([
      "https://pi.example.test/api/machines/remote%20%2F%3F/sessions/s%20%2F%3F/notifications?cwd=%2Frepo+with+spaces",
      "https://pi.example.test/api/machines/remote%20%2F%3F/sessions/s%20%2F%3F/notifications/dismiss",
      "https://pi.example.test/api/machines/remote%20%2F%3F/sessions/s%20%2F%3F/notifications/dismiss-all",
    ]);
    expect(JSON.parse(requestBody(fetchCall(fetchMock, 1)[1]))).toEqual({ cwd: ref.cwd, daemonInstanceId: "daemon-a", notificationId: "opaque/id?" });
    expect(JSON.parse(requestBody(fetchCall(fetchMock, 2)[1]))).toEqual({ cwd: ref.cwd, daemonInstanceId: "daemon-a", throughOrder: 1, throughOverflowWatermark: 7 });
  });
});

describe("machine-scoped file suggestion API", () => {
  it("uses the workspace-scoped route and forwards cancellation to fetch", async () => {
    const fetchMock = stubJsonFetch([]);
    const { signal } = new AbortController();

    await filesApi.files("README", { projectId: "p 1", workspaceId: "w/1", scope: "tracked", machineId: "remote a" }, { signal });

    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchCall(fetchMock, 0);
    expect(url).toBe("https://pi.example.test/api/machines/remote%20a/projects/p%201/workspaces/w%2F1/files?q=README&scope=tracked");
    expect(init?.signal).toBe(signal);
  });
});

describe("machine-scoped workspace API", () => {
  it("keeps project ids in one encoded route segment and preserves provider diagnostics", async () => {
    const projectId = "../p /?";
    const listedWorkspace = { ...workspace, projectId };
    const response = {
      status: "degraded",
      projectId,
      ownerPluginId: "replacement",
      workspaces: [listedWorkspace],
      diagnostics: [{ code: "list-failed", message: "backend unavailable", tier: "primary", pluginId: "replacement" }],
    };
    const fetchMock = stubSequenceFetch([jsonResponse(response), jsonResponse(response)]);

    const resolution = await workspacesApi.workspaceResolution(projectId, "remote a");
    const listed = await workspacesApi.workspaces(projectId, "remote a");

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchCall(fetchMock, 0)[0]).toBe("https://pi.example.test/api/machines/remote%20a/projects/..%2Fp%20%2F%3F/workspaces");
    expect(fetchCall(fetchMock, 1)[0]).toBe(fetchCall(fetchMock, 0)[0]);
    expect(resolution).toMatchObject({
      status: "degraded",
      ownerPluginId: "replacement",
      diagnostics: [{ code: "list-failed", pluginId: "replacement" }],
    });
    expect(listed).toEqual([listedWorkspace]);
  });
});

describe("machine-scoped workspace removal API", () => {
  it("deletes workspaces through the selected machine scope with the confirmed host precondition", async () => {
    const fetchMock = stubJsonFetch(commandRun);

    await workspacesApi.deleteWorkspace("p 1", "w/1", "v1.confirmed", "remote a");

    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchCall(fetchMock, 0);
    expect(url).toBe("https://pi.example.test/api/machines/remote%20a/projects/p%201/workspaces/w%2F1");
    expect(init?.method).toBe("DELETE");
    expect(init?.body).toBe(JSON.stringify({ precondition: "v1.confirmed" }));
  });

});

describe("workspace file read API", () => {
  it("forwards caller cancellation through selected-machine tree and file requests", async () => {
    const fetchMock = stubSequenceFetch([
      jsonResponse({ path: "src", entries: [], scannedAt: "2026-06-25T00:00:00.000Z", truncated: false }),
      jsonResponse({ path: "README.md", encoding: "utf8", size: 2, modifiedAt: "2026-06-25T00:00:00.000Z", content: "hi", truncated: false, binary: false }),
    ]);
    const controller = new AbortController();

    await workspacesApi.workspaceTree("p 1", "w/1", "src", "remote a", { signal: controller.signal });
    await workspacesApi.workspaceFile("p 1", "w/1", "README.md", "remote a", { signal: controller.signal });

    expect(fetchCall(fetchMock, 0)[0]).toBe("https://pi.example.test/api/machines/remote%20a/projects/p%201/workspaces/w%2F1/tree?path=src");
    expect(fetchCall(fetchMock, 1)[0]).toBe("https://pi.example.test/api/machines/remote%20a/projects/p%201/workspaces/w%2F1/file?path=README.md");
    expect(fetchCall(fetchMock, 0)[1]?.signal).toBe(controller.signal);
    expect(fetchCall(fetchMock, 1)[1]?.signal).toBe(controller.signal);
  });

  it("sends the requested tree listing detail in the query", async () => {
    const fetchMock = stubJsonFetch({ path: "", entries: [], scannedAt: "2026-06-25T00:00:00.000Z", truncated: false });

    await workspacesApi.workspaceTree("p 1", "w/1", "", "local", { metadata: "none" });

    expect(fetchCall(fetchMock, 0)[0]).toBe("https://pi.example.test/api/machines/local/projects/p%201/workspaces/w%2F1/tree?path=&metadata=none");
  });
});

describe("workspace directory delete API", () => {
  it.each([
    [undefined, ""],
    [{ recursive: false }, ""],
    [{ recursive: true }, "&recursive=true"],
  ] as const)("sends recursive deletion only for explicit opt-in (%j)", async (options, recursiveQuery) => {
    vi.stubEnv("BASE_URL", "./");
    vi.stubGlobal("document", { baseURI: "https://pi.example.test/nested/pi-web/" });
    const result = { path: "reports/a #1", existed: true };
    const fetchMock = stubJsonFetch(result);

    await expect(workspacesApi.deleteWorkspaceDirectory("p 1", "w/1", result.path, options, "remote a")).resolves.toEqual(result);
    const [url, init] = fetchCall(fetchMock, 0);
    expect(url).toBe(`https://pi.example.test/nested/pi-web/api/machines/remote%20a/projects/p%201/workspaces/w%2F1/directory?path=reports%2Fa+%231${recursiveQuery}`);
    expect(init?.method).toBe("DELETE");
  });
});

describe("workspace directory move API", () => {
  it("posts encoded workspace-relative paths to the selected machine under the application base", async () => {
    vi.stubEnv("BASE_URL", "./");
    vi.stubGlobal("document", { baseURI: "https://pi.example.test/nested/pi-web/" });
    const result = { fromPath: "reports/a #1", toPath: "archive/a +1" };
    const fetchMock = stubJsonFetch(result);

    await expect(workspacesApi.moveWorkspaceDirectory("p 1", "w/1", result.fromPath, result.toPath, "remote a")).resolves.toEqual(result);
    const [url, init] = fetchCall(fetchMock, 0);
    expect(url).toBe("https://pi.example.test/nested/pi-web/api/machines/remote%20a/projects/p%201/workspaces/w%2F1/directory/move?fromPath=reports%2Fa+%231&toPath=archive%2Fa+%2B1");
    expect(init?.method).toBe("POST");
  });
});

describe("workspace file write API", () => {
  it("writes text on the local route and parses the file response", async () => {
    const response = { path: "hello.txt", size: 11, modifiedAt: "2026-06-10T00:00:00.000Z", created: true };
    const fetchMock = stubJsonFetch(response);

    await expect(workspacesApi.writeWorkspaceFile("p 1", "w/1", "hello.txt", "hello world")).resolves.toEqual(response);

    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchCall(fetchMock, 0);
    expect(url).toBe("https://pi.example.test/api/machines/local/projects/p%201/workspaces/w%2F1/file?path=hello.txt");
    expect(init?.method).toBe("PUT");
    expect(new Headers(init?.headers).get("content-type")).toBe("text/plain");
    expect(init?.body).toEqual(new TextEncoder().encode("hello world"));
  });

  it("writes binary bytes through the encoded remote route", async () => {
    const fetchMock = stubJsonFetch({ path: "image.png", size: 4, modifiedAt: "2026-06-10T00:00:00.000Z", created: true });
    const binary = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

    await workspacesApi.writeWorkspaceFile("p 1", "w/1", "image.png", binary, undefined, "remote a");

    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchCall(fetchMock, 0);
    expect(url).toBe("https://pi.example.test/api/machines/remote%20a/projects/p%201/workspaces/w%2F1/file?path=image.png");
    expect(init?.method).toBe("PUT");
    expect(new Headers(init?.headers).get("content-type")).toBe("application/octet-stream");
    expect(init?.body).toEqual(binary);
  });

  it("sends createDirs and overwrite query parameters", async () => {
    const fetchMock = stubJsonFetch({ path: "config/new.json", size: 10, modifiedAt: "2026-06-10T00:00:00.000Z", created: true });

    await workspacesApi.writeWorkspaceFile("p 1", "w/1", "config/new.json", "{\"a\":1}", { createDirs: false, overwrite: false });

    expect(fetchMock).toHaveBeenCalledOnce();
    const [url] = fetchCall(fetchMock, 0);
    expect(url).toContain("createDirs=false");
    expect(url).toContain("overwrite=false");
  });
});

type FetchLike = (url: string | URL | Request, init?: RequestInit) => Promise<Response>;
type FetchMock = ReturnType<typeof vi.fn<FetchLike>>;

function stubJsonFetch(value: unknown): FetchMock {
  return stubResponseFetch(jsonResponse(value));
}

function stubSequenceFetch(responses: Response[]): FetchMock {
  const fetchMock = vi.fn<FetchLike>(() => {
    const response = responses.shift();
    if (response === undefined) throw new Error("No fetch response queued");
    return Promise.resolve(response);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function stubResponseFetch(response: Response): FetchMock {
  const fetchMock = vi.fn<FetchLike>(() => Promise.resolve(response));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function fetchCall(fetchMock: FetchMock, index: number): Parameters<FetchLike> {
  const call = fetchMock.mock.calls[index];
  if (call === undefined) throw new Error(`Missing fetch call ${String(index)}`);
  return call;
}

function requestBody(init: RequestInit | undefined): string {
  if (typeof init?.body !== "string") throw new Error("Expected string request body");
  return init.body;
}

function sessionInfoResponse(id: string) {
  return { id, path: `/tmp/${id}.jsonl`, cwd: "/repo", created: "now", modified: "now", messageCount: 0, firstMessage: "" };
}

function dialogStatusWire() {
  return {
    sessionId: "s /?",
    isStreaming: true,
    isCompacting: false,
    isBashRunning: false,
    pendingMessageCount: 0,
    tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    cost: 0,
  };
}

// The parsed status normalizes older wire snapshots without queue/activity fields.
function parsedDialogStatus() {
  return { ...dialogStatusWire(), queuedMessages: [], recentlyActiveElsewhere: false };
}

function piWebConfigResponse(config: PiWebConfigValues) {
  return {
    path: "/tmp/pi-web/config.json",
    exists: true,
    config,
    effectiveConfig: config,
    envOverrides: { host: false, port: false, allowedHosts: false, spawnSessions: false, subsessions: false, sessionMessages: false, askUser: false },
  };
}

function piWebPluginsResponse() {
  return {
    lifecycleVersion: 2,
    plugins: [{ id: "info", module: "/pi-web-plugins/info/plugin.js", source: "test", scope: "local", machineSpecific: false, enabled: true, discovered: true, conflict: false }],
    diagnostics: [],
    serverRuntime: {
      status: "available",
      terminalMode: "required",
      desiredSafeStart: "off",
      restartRequired: false,
      recovery: {
        showSafeStart: "pi-web plugins safe-start show",
        bundledOnly: "pi-web plugins safe-start set bundled-only --restart",
        noServerPlugins: "pi-web plugins safe-start set none --restart",
        clearSafeStart: "pi-web plugins safe-start clear --restart",
      },
    },
  };
}

function jsonResponse(value: unknown): Response {
  return new Response(JSON.stringify(value), { status: 200, headers: { "content-type": "application/json" } });
}

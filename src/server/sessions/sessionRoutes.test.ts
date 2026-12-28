import { resolve } from "node:path";
import { once } from "node:events";
import Fastify, { type FastifyInstance } from "fastify";
import fastifyWebsocket from "@fastify/websocket";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ASK_USER_COMMENT_MAX_LENGTH, ASK_USER_ID_MAX_LENGTH, ASK_USER_OTHER_TEXT_MAX_LENGTH, ASK_USER_QUESTION_LIMIT, EXTENSION_DIALOG_ID_MAX_LENGTH, EXTENSION_DIALOG_INPUT_MAX_LENGTH, SESSION_TREE_CUSTOM_INSTRUCTIONS_MAX_LENGTH, SESSION_UNREAD_CATALOG_ID_MAX_LENGTH } from "../../shared/apiTypes.js";
import type {
  AskUserSubmission,
  ExtensionDialogAnswer,
  ExtensionDialogCloseResponse,
  MessagePage,
  SessionBulkArchiveResponse,
  SessionBulkDeleteArchivedResponse,
  SessionBulkMutationRef,
  SessionCleanupExecuteResponse,
  SessionCleanupPreviewResponse,
  SessionInfo,
  SessionModelCatalogResponse,
  SessionModelScopeMode,
  SessionNotificationDismissAllRequest,
  SessionNotificationDismissRequest,
  SessionNotificationInboxSnapshot,
  SessionRef,
  SessionStatus,
  SessionStreamSnapshot,
  SessionTreeForkRequest,
  SessionTreeForkResult,
  SessionTreeNavigateRequest,
  SessionUnreadAcknowledgeRequest,
  SessionUnreadCatalogSnapshot,
  SessionTreeNavigateResult,
} from "../../shared/apiTypes.js";
import { SessionEventHub } from "../realtime/sessionEventHub.js";
import { PiSessionService, type PiSessionManagerGateway } from "./piSessionService.js";
import { emptyArchiveStore, fakeRuntime, runtimeCreator, sessionGateway, sessionRecord, testModelRuntime } from "./piSessionService.testSupport.js";
import { SessionNotificationStore } from "./sessionNotificationStore.js";
import type { SessionRouteRef, SessionRouteService } from "./sessionService.js";
import type { ClientSession } from "../types.js";
import { registerSessionRoutes } from "./sessionRoutes.js";
import type { NormalizedSessionCleanupRequest } from "./sessionCleanup.js";
import type { SessionMedia } from "./sessionMediaIndex.js";

const TEST_AGENT_DIR = "/tmp/pi-web-test-agent";

let app: FastifyInstance;
let service: PiSessionService;
let sessionManager: RejectingSessionManager;

beforeEach(async () => {
  app = Fastify({ logger: false });
  await app.register(fastifyWebsocket);
  sessionManager = new RejectingSessionManager();
  const eventHub = new SessionEventHub();
  service = new PiSessionService(eventHub, { agentDir: TEST_AGENT_DIR, modelRuntime: testModelRuntime, sessionManager, heartbeatIntervalMs: 60_000 });
  registerSessionRoutes(app, service, eventHub);
});

afterEach(async () => {
  await service.dispose();
  await app.close();
});

describe("session routes", () => {
  it("returns notification catalog and selected-inbox snapshots with required cwd context", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    registerSessionRoutes(routeApp, routeService, eventHub);

    try {
      const requestCwd = resolve("/repo");
      const catalog = await routeApp.inject({ method: "GET", url: "/sessions/notifications" });
      const inbox = await routeApp.inject({ method: "GET", url: `/sessions/session-1/notifications?cwd=${encodeURIComponent(requestCwd)}` });

      expect(catalog.statusCode).toBe(200);
      expect(catalog.json()).toEqual({ daemonInstanceId: "daemon-test", catalogRevision: 0, sessions: [] });
      expect(inbox.statusCode).toBe(200);
      expect(inbox.json()).toMatchObject({ daemonInstanceId: "daemon-test", summary: { sessionId: "session-1", cwd: requestCwd } });
      expect(routeService.notificationInboxCalls).toEqual([{ id: "session-1", cwd: requestCwd }]);
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("returns unread snapshots and validates race-safe acknowledgement cutoffs", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    registerSessionRoutes(routeApp, routeService, eventHub);

    try {
      const requestCwd = resolve("/repo");
      const catalog = await routeApp.inject({ method: "GET", url: "/sessions/unread" });
      const marked = await routeApp.inject({ method: "POST", url: "/sessions/session-1/unread", payload: { cwd: requestCwd } });
      const invalidMark = await routeApp.inject({ method: "POST", url: "/sessions/session-1/unread", payload: {} });
      const acknowledged = await routeApp.inject({
        method: "POST",
        url: "/sessions/session-1/unread/acknowledge",
        payload: { cwd: requestCwd, catalogId: "catalog-test", throughCompletionOrder: 7 },
      });
      const invalid = await routeApp.inject({
        method: "POST",
        url: "/sessions/session-1/unread/acknowledge",
        payload: { cwd: requestCwd, catalogId: "catalog-test", throughCompletionOrder: 0 },
      });
      const oversized = await routeApp.inject({
        method: "POST",
        url: "/sessions/session-1/unread/acknowledge",
        payload: {
          cwd: requestCwd,
          catalogId: "x".repeat(SESSION_UNREAD_CATALOG_ID_MAX_LENGTH + 1),
          throughCompletionOrder: 7,
        },
      });

      expect(catalog.statusCode).toBe(200);
      expect(catalog.json()).toEqual(routeService.unreadCatalogResponse);
      expect(marked.statusCode).toBe(200);
      expect(marked.json()).toEqual(routeService.unreadCatalogResponse);
      expect(invalidMark.statusCode).toBe(400);
      expect(routeService.markUnreadCalls).toEqual([{ sessionId: "session-1", cwd: requestCwd }]);
      expect(acknowledged.statusCode).toBe(200);
      expect(acknowledged.json()).toEqual(routeService.unreadCatalogResponse);
      expect(invalid.statusCode).toBe(400);
      expect(invalid.json()).toEqual({ error: "throughCompletionOrder field must be positive" });
      expect(oversized.statusCode).toBe(400);
      expect(oversized.json()).toEqual({ error: "catalogId field is too long" });
      expect(routeService.acknowledgeUnreadCalls).toEqual([{
        sessionId: "session-1",
        request: { cwd: requestCwd, catalogId: "catalog-test", throughCompletionOrder: 7 },
      }]);
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("reports unread backend failures as unavailable while keeping validation errors at 400", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    routeService.unreadError = new Error("unread persistence unavailable");
    registerSessionRoutes(routeApp, routeService, eventHub);

    try {
      const catalog = await routeApp.inject({ method: "GET", url: "/sessions/unread" });
      const acknowledgement = await routeApp.inject({
        method: "POST",
        url: "/sessions/session-1/unread/acknowledge",
        payload: { cwd: resolve("/repo"), catalogId: "catalog-test", throughCompletionOrder: 7 },
      });
      const invalid = await routeApp.inject({
        method: "POST",
        url: "/sessions/session-1/unread/acknowledge",
        payload: { cwd: "relative", catalogId: "catalog-test", throughCompletionOrder: 7 },
      });

      const marked = await routeApp.inject({ method: "POST", url: "/sessions/session-1/unread", payload: { cwd: resolve("/repo") } });
      expect(marked.statusCode).toBe(503);
      expect(marked.json()).toEqual({ error: "unread persistence unavailable" });
      expect(catalog.statusCode).toBe(503);
      expect(acknowledgement.statusCode).toBe(503);
      expect(catalog.json()).toEqual({ error: "unread persistence unavailable" });
      expect(acknowledgement.json()).toEqual({ error: "unread persistence unavailable" });
      expect(invalid.statusCode).toBe(400);
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("validates and forwards idempotent notification dismissal cutoffs", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    registerSessionRoutes(routeApp, routeService, eventHub);

    try {
      const requestCwd = resolve("/repo");
      const dismiss = await routeApp.inject({
        method: "POST",
        url: "/sessions/session-1/notifications/dismiss",
        payload: { cwd: requestCwd, daemonInstanceId: "daemon-test", notificationId: "notice-1" },
      });
      const dismissAll = await routeApp.inject({
        method: "POST",
        url: "/sessions/session-1/notifications/dismiss-all",
        payload: { cwd: requestCwd, daemonInstanceId: "daemon-test", throughOrder: 12, throughOverflowWatermark: 3 },
      });

      expect(dismiss.statusCode).toBe(200);
      expect(dismissAll.statusCode).toBe(200);
      expect(routeService.dismissNotificationCalls).toEqual([{
        ref: { id: "session-1", cwd: requestCwd },
        request: { daemonInstanceId: "daemon-test", notificationId: "notice-1" },
      }]);
      expect(routeService.dismissAllNotificationCalls).toEqual([{
        ref: { id: "session-1", cwd: requestCwd },
        request: { daemonInstanceId: "daemon-test", throughOrder: 12, throughOverflowWatermark: 3 },
      }]);
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("keeps stale notification mutations harmless and rejects mismatched ownership", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const requestCwd = resolve("/repo");
    const notificationStore = new SessionNotificationStore({ daemonInstanceId: "daemon-current" });
    const registration = notificationStore.registerSession("session-1", requestCwd);
    notificationStore.addNotification(registration.generation, "keep", "warning");
    const routeService = new PiSessionService(eventHub, {
      agentDir: TEST_AGENT_DIR,
      modelRuntime: testModelRuntime,
      notificationStore,
      sessionManager: new RejectingSessionManager(),
      heartbeatIntervalMs: 60_000,
    });
    registerSessionRoutes(routeApp, routeService, eventHub);

    try {
      const stale = await routeApp.inject({
        method: "POST",
        url: "/sessions/session-1/notifications/dismiss-all",
        payload: { cwd: requestCwd, daemonInstanceId: "daemon-old", throughOrder: Number.MAX_SAFE_INTEGER, throughOverflowWatermark: Number.MAX_SAFE_INTEGER },
      });
      const mismatch = await routeApp.inject({ method: "GET", url: `/sessions/session-1/notifications?cwd=${encodeURIComponent(resolve("/other"))}` });
      const missing = await routeApp.inject({ method: "GET", url: `/sessions/missing/notifications?cwd=${encodeURIComponent(requestCwd)}` });

      expect(stale.statusCode).toBe(200);
      expect(stale.json()).toMatchObject({ summary: { retainedCount: 1, inboxRevision: 1 } });
      expect(mismatch.statusCode).toBe(400);
      expect(mismatch.json()).toEqual({ error: "Session cwd mismatch" });
      expect(missing.statusCode).toBe(404);
      expect(missing.json()).toEqual({ error: "Session not found" });
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("rejects malformed notification requests before calling the service", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    registerSessionRoutes(routeApp, routeService, eventHub);

    try {
      const missingCwd = await routeApp.inject({ method: "GET", url: "/sessions/session-1/notifications" });
      const unsafeCutoff = await routeApp.inject({
        method: "POST",
        url: "/sessions/session-1/notifications/dismiss-all",
        payload: { cwd: "/repo", daemonInstanceId: "daemon-test", throughOrder: Number.MAX_SAFE_INTEGER + 1, throughOverflowWatermark: 0 },
      });

      expect(missingCwd.statusCode).toBe(400);
      expect(missingCwd.json()).toEqual({ error: "cwd field must be a string" });
      expect(unsafeCutoff.statusCode).toBe(400);
      expect(unsafeCutoff.json()).toEqual({ error: "throughOrder field must be a non-negative safe integer" });
      expect(routeService.notificationInboxCalls).toEqual([]);
      expect(routeService.dismissAllNotificationCalls).toEqual([]);
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("strictly parses cwd-scoped exact-entry navigation requests without retainCheckpoint", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    registerSessionRoutes(routeApp, routeService, eventHub);

    try {
      const response = await routeApp.inject({
        method: "POST",
        url: "/sessions/session-1/tree/navigate",
        payload: {
          cwd: "/repo/./",
          targetId: "entry-2",
          expectedLeafId: null,
          summary: { mode: "custom", instructions: "  focus on tests  " },
        },
      });

      const withoutSummary = await routeApp.inject({
        method: "POST",
        url: "/sessions/session-1/tree/navigate",
        payload: { cwd: "/repo", targetId: "entry-1", expectedLeafId: "leaf-1", summary: { mode: "none" } },
      });
      const withDefaultSummary = await routeApp.inject({
        method: "POST",
        url: "/sessions/session-1/tree/navigate",
        payload: { cwd: "/repo", targetId: "entry-3", expectedLeafId: "leaf-2", summary: { mode: "default" } },
      });

      expect([response.statusCode, withoutSummary.statusCode, withDefaultSummary.statusCode]).toEqual([200, 200, 200]);
      expect(response.json()).toEqual({ cancelled: false, editorText: "edit this" });
      expect(routeService.navigateTreeCalls).toStrictEqual([
        {
          lookup: { id: "session-1", cwd: resolve("/repo") },
          request: { targetId: "entry-2", expectedLeafId: null, summary: { mode: "custom", instructions: "focus on tests" } },
        },
        {
          lookup: { id: "session-1", cwd: resolve("/repo") },
          request: { targetId: "entry-1", expectedLeafId: "leaf-1", summary: { mode: "none" } },
        },
        {
          lookup: { id: "session-1", cwd: resolve("/repo") },
          request: { targetId: "entry-3", expectedLeafId: "leaf-2", summary: { mode: "default" } },
        },
      ]);
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("rejects malformed session tree navigation unions before calling the service", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    registerSessionRoutes(routeApp, routeService, eventHub);
    const base = { targetId: "entry-2", expectedLeafId: "leaf-1", summary: { mode: "none" } };
    const malformed: Record<string, unknown>[] = [
      { targetId: "entry-2", summary: { mode: "none" } },
      { ...base, expectedLeafId: 1 },
      { ...base, summary: { mode: "future" } },
      { ...base, summary: { mode: "none", instructions: "not allowed" } },
      { ...base, summary: { mode: "default", instructions: "not allowed" } },
      { ...base, summary: { mode: "custom" } },
      { ...base, summary: { mode: "custom", instructions: "   " } },
      { ...base, summary: { mode: "custom", instructions: "x".repeat(SESSION_TREE_CUSTOM_INSTRUCTIONS_MAX_LENGTH + 1) } },
      { ...base, summary: { mode: "custom", instructions: "focus", extra: true } },
    ];

    try {
      for (const payload of malformed) {
        const response = await routeApp.inject({ method: "POST", url: "/sessions/session-1/tree/navigate", payload });
        expect(response.statusCode).toBe(400);
      }
      expect(routeService.navigateTreeCalls).toEqual([]);
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("strictly parses cwd-scoped exact-entry fork requests without retainCheckpoint", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    registerSessionRoutes(routeApp, routeService, eventHub);

    try {
      const response = await routeApp.inject({
        method: "POST",
        url: "/sessions/session-1/tree/fork",
        payload: { cwd: "/repo/./", entryId: "entry-2", expectedLeafId: "leaf-1" },
      });
      const nullLeaf = await routeApp.inject({
        method: "POST",
        url: "/sessions/session-1/tree/fork",
        payload: { cwd: "/repo", entryId: "entry-3", expectedLeafId: null },
      });

      expect([response.statusCode, nullLeaf.statusCode]).toEqual([200, 200]);
      expect(response.json()).toEqual({
        cancelled: false,
        session: {
          id: "session-1-fork",
          cwd: "/workspace",
          path: "/sessions/session-1-fork.jsonl",
          created: "2026-01-01T00:00:00.000Z",
          modified: "2026-01-01T00:01:00.000Z",
          messageCount: 3,
          firstMessage: "",
        },
        promptDraft: "draft this",
      });
      expect(routeService.forkFromTreeCalls).toStrictEqual([
        {
          lookup: { id: "session-1", cwd: resolve("/repo") },
          request: { entryId: "entry-2", expectedLeafId: "leaf-1" },
        },
        {
          lookup: { id: "session-1", cwd: resolve("/repo") },
          request: { entryId: "entry-3", expectedLeafId: null },
        },
      ]);
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it.each([true, false])("forwards retainCheckpoint=%s for session tree navigation and forks", async (retainCheckpoint) => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const routeService = new CapturingRouteSessionService();
    registerSessionRoutes(routeApp, routeService, new SessionEventHub());
    const navigation: SessionTreeNavigateRequest = {
      targetId: "entry-2",
      expectedLeafId: "leaf-1",
      summary: { mode: "none" },
      retainCheckpoint,
    };
    const fork: SessionTreeForkRequest = { entryId: "entry-2", expectedLeafId: "leaf-1", retainCheckpoint };

    try {
      const navigateResponse = await routeApp.inject({
        method: "POST",
        url: "/sessions/session-1/tree/navigate",
        payload: { cwd: "/repo", ...navigation },
      });
      const forkResponse = await routeApp.inject({
        method: "POST",
        url: "/sessions/session-1/tree/fork",
        payload: { cwd: "/repo", ...fork },
      });

      expect([navigateResponse.statusCode, forkResponse.statusCode]).toEqual([200, 200]);
      expect(routeService.navigateTreeCalls).toStrictEqual([{ lookup: { id: "session-1", cwd: resolve("/repo") }, request: navigation }]);
      expect(routeService.forkFromTreeCalls).toStrictEqual([{ lookup: { id: "session-1", cwd: resolve("/repo") }, request: fork }]);
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it.each(["navigate", "fork"])("rejects non-boolean retainCheckpoint on tree/%s before calling the service", async (operation) => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const routeService = new CapturingRouteSessionService();
    registerSessionRoutes(routeApp, routeService, new SessionEventHub());
    const base = operation === "navigate"
      ? { cwd: "/repo", targetId: "entry-2", expectedLeafId: "leaf-1", summary: { mode: "none" } }
      : { cwd: "/repo", entryId: "entry-2", expectedLeafId: "leaf-1" };
    const malformed: unknown[] = [null, "true", "false", "", 0, 1, [], {}];

    try {
      for (const retainCheckpoint of malformed) {
        const response = await routeApp.inject({
          method: "POST",
          url: `/sessions/session-1/tree/${operation}`,
          payload: { ...base, retainCheckpoint },
        });

        expect(response.statusCode).toBe(400);
        expect(response.json()).toEqual({ error: "retainCheckpoint field must be a boolean" });
      }
      expect(routeService.navigateTreeCalls).toEqual([]);
      expect(routeService.forkFromTreeCalls).toEqual([]);
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("rejects malformed session tree fork requests before calling the service", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    registerSessionRoutes(routeApp, routeService, eventHub);
    const base = { cwd: "/repo", entryId: "entry-2", expectedLeafId: "leaf-1" };
    const malformed: Record<string, unknown>[] = [
      { cwd: "/repo", expectedLeafId: "leaf-1" },
      { ...base, entryId: "   " },
      { ...base, entryId: 42 },
      { cwd: "/repo", entryId: "entry-2" },
      { ...base, expectedLeafId: 1 },
      { ...base, expectedLeafId: "" },
    ];

    try {
      for (const payload of malformed) {
        const response = await routeApp.inject({ method: "POST", url: "/sessions/session-1/tree/fork", payload });
        expect(response.statusCode).toBe(400);
      }
      const missingBody = await routeApp.inject({ method: "POST", url: "/sessions/session-1/tree/fork" });
      expect(missingBody.statusCode).toBe(400);
      expect(routeService.forkFromTreeCalls).toEqual([]);
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("maps session tree fork service errors to status codes", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    registerSessionRoutes(routeApp, routeService, eventHub);
    const payload = { cwd: "/repo", entryId: "entry-2", expectedLeafId: "leaf-1" };

    try {
      routeService.forkFromTreeError = new Error("Session not found");
      const missing = await routeApp.inject({ method: "POST", url: "/sessions/session-1/tree/fork", payload });
      expect(missing.statusCode).toBe(404);
      expect(missing.json()).toEqual({ error: "Session not found" });

      routeService.forkFromTreeError = new Error("Stop current session activity before forking the session tree");
      const active = await routeApp.inject({ method: "POST", url: "/sessions/session-1/tree/fork", payload });
      expect(active.statusCode).toBe(400);
      expect(active.json()).toEqual({ error: "Stop current session activity before forking the session tree" });
      expect(routeService.forkFromTreeCalls).toEqual([]);
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("parses question responses and skips and returns ordinary session status", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    registerSessionRoutes(routeApp, routeService, eventHub);

    try {
      const submitted = await routeApp.inject({
        method: "POST",
        url: "/sessions/session-1/ask/submit",
        payload: {
          cwd: "/repo/./",
          askId: "ask-1",
          answers: [{ id: "db", values: ["pg"], comment: "behind pgbouncer" }, { id: "cache", values: [], otherText: "redis" }],
        },
      });
      const cancelled = await routeApp.inject({
        method: "POST",
        url: "/sessions/session-1/ask/cancel",
        payload: { cwd: "/repo/./", askId: "ask-2" },
      });

      expect(submitted.statusCode).toBe(200);
      expect(submitted.json()).toMatchObject({ sessionId: "session-1" });
      expect(routeService.submitAskCalls).toEqual([{
        lookup: { id: "session-1", cwd: resolve("/repo") },
        askId: "ask-1",
        submission: {
          answers: [{ id: "db", values: ["pg"], comment: "behind pgbouncer" }, { id: "cache", values: [], otherText: "redis" }],
        },
      }]);
      expect(cancelled.statusCode).toBe(200);
      expect(cancelled.json()).toMatchObject({ sessionId: "session-1" });
      expect(routeService.cancelAskCalls).toEqual([{ lookup: { id: "session-1", cwd: resolve("/repo") }, askId: "ask-2" }]);
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("rejects malformed ask payloads before calling the service", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    registerSessionRoutes(routeApp, routeService, eventHub);
    const malformed: Record<string, unknown>[] = [
      { cwd: "/repo", answers: [] },
      { cwd: "/repo", askId: "", answers: [] },
      { cwd: "/repo", askId: "x".repeat(ASK_USER_ID_MAX_LENGTH + 1), answers: [] },
      { cwd: "/repo", askId: "ask-1" },
      { cwd: "/repo", askId: "ask-1", answers: {} },
      { cwd: "/repo", askId: "ask-1", answers: [{ values: ["pg"] }] },
      { cwd: "/repo", askId: "ask-1", answers: [{ id: "db" }] },
      { cwd: "/repo", askId: "ask-1", answers: [{ id: "db", values: [1] }] },
      { cwd: "/repo", askId: "ask-1", answers: [{ id: "db", values: [], otherText: 7 }] },
      { cwd: "/repo", askId: "ask-1", answers: [{ id: "db", values: [], otherText: "x".repeat(ASK_USER_OTHER_TEXT_MAX_LENGTH + 1) }] },
      { cwd: "/repo", askId: "ask-1", answers: [{ id: "db", values: ["pg"], comment: 7 }] },
      { cwd: "/repo", askId: "ask-1", answers: [{ id: "db", values: ["pg"], comment: "x".repeat(ASK_USER_COMMENT_MAX_LENGTH + 1) }] },
      { cwd: "/repo", askId: "ask-1", answers: new Array<unknown>(ASK_USER_QUESTION_LIMIT + 1).fill({ id: "db", values: [] }) },
    ];

    try {
      for (const payload of malformed) {
        const response = await routeApp.inject({ method: "POST", url: "/sessions/session-1/ask/submit", payload });
        expect(response.statusCode).toBe(400);
      }
      const cancelWithoutAskId = await routeApp.inject({ method: "POST", url: "/sessions/session-1/ask/cancel", payload: {} });

      expect(cancelWithoutAskId.statusCode).toBe(400);
      expect(routeService.submitAskCalls).toEqual([]);
      expect(routeService.cancelAskCalls).toEqual([]);
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("maps a missing session on an ask submission to 404", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    routeService.askError = new Error("Session not found");
    registerSessionRoutes(routeApp, routeService, eventHub);

    try {
      const response = await routeApp.inject({ method: "POST", url: "/sessions/session-1/ask/submit", payload: { cwd: "/repo", askId: "ask-1", answers: [] } });

      expect(response.statusCode).toBe(404);
      expect(response.json()).toEqual({ error: "Session not found" });
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("parses dialog answers and cancels and reports both closed and stale outcomes", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    registerSessionRoutes(routeApp, routeService, eventHub);

    try {
      const answered = await routeApp.inject({
        method: "POST",
        url: "/sessions/session-1/dialogs/answer",
        payload: { cwd: "/repo/./", dialogId: "dialog-1", value: true },
      });
      const answeredText = await routeApp.inject({
        method: "POST",
        url: "/sessions/session-1/dialogs/answer",
        payload: { cwd: "/repo", dialogId: "dialog-2", value: "typed text" },
      });
      const cancelled = await routeApp.inject({
        method: "POST",
        url: "/sessions/session-1/dialogs/cancel",
        payload: { cwd: "/repo", dialogId: "dialog-3" },
      });

      expect(answered.statusCode).toBe(200);
      expect(answered.json()).toMatchObject({ result: "closed", sessionStatus: { sessionId: "session-1" } });
      expect(answeredText.statusCode).toBe(200);
      expect(routeService.answerDialogCalls).toEqual([
        { lookup: { id: "session-1", cwd: resolve("/repo") }, dialogId: "dialog-1", value: true },
        { lookup: { id: "session-1", cwd: resolve("/repo") }, dialogId: "dialog-2", value: "typed text" },
      ]);
      expect(cancelled.statusCode).toBe(200);
      expect(cancelled.json()).toMatchObject({ result: "stale" });
      expect(routeService.cancelDialogCalls).toEqual([{ lookup: { id: "session-1", cwd: resolve("/repo") }, dialogId: "dialog-3" }]);
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("rejects malformed dialog payloads before calling the service", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    registerSessionRoutes(routeApp, routeService, eventHub);
    const malformedAnswers: Record<string, unknown>[] = [
      { value: true },
      { dialogId: "", value: true },
      { dialogId: "x".repeat(EXTENSION_DIALOG_ID_MAX_LENGTH + 1), value: true },
      { dialogId: "dialog-1" },
      { dialogId: "dialog-1", value: 7 },
      { dialogId: "dialog-1", value: ["option"] },
      { dialogId: "dialog-1", value: "x".repeat(EXTENSION_DIALOG_INPUT_MAX_LENGTH + 1) },
    ];

    try {
      for (const payload of malformedAnswers) {
        const response = await routeApp.inject({ method: "POST", url: "/sessions/session-1/dialogs/answer", payload });
        expect(response.statusCode).toBe(400);
      }
      const cancelWithoutDialogId = await routeApp.inject({ method: "POST", url: "/sessions/session-1/dialogs/cancel", payload: {} });

      expect(cancelWithoutDialogId.statusCode).toBe(400);
      expect(routeService.answerDialogCalls).toEqual([]);
      expect(routeService.cancelDialogCalls).toEqual([]);
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("maps a missing session on a dialog answer to 404", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    routeService.dialogError = new Error("Session not found");
    registerSessionRoutes(routeApp, routeService, eventHub);

    try {
      const response = await routeApp.inject({ method: "POST", url: "/sessions/session-1/dialogs/answer", payload: { cwd: "/repo", dialogId: "dialog-1", value: true } });

      expect(response.statusCode).toBe(404);
      expect(response.json()).toEqual({ error: "Session not found" });
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("rejects prompt payloads that omit text without opening a session", async () => {
    const response = await app.inject({ method: "POST", url: "/sessions/session-1/prompt", payload: { cwd: "/repo", body: "Build the thing" } });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({ error: "Prompt text is required" });
    expect(sessionManager.calls).toEqual({ create: 0, list: 0, listAll: 0, open: 0 });
  });

  it("rejects per-session routes that omit cwd without calling the service", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    registerSessionRoutes(routeApp, routeService, eventHub);

    try {
      const statusResponse = await routeApp.inject({ method: "GET", url: "/sessions/session-1/status" });
      const promptResponse = await routeApp.inject({ method: "POST", url: "/sessions/session-1/prompt", payload: { text: "hello" } });
      const bulkResponse = await routeApp.inject({ method: "POST", url: "/sessions/bulk/archive", payload: { sessions: [{ id: "session-1" }] } });

      expect(statusResponse.statusCode).toBe(400);
      expect(statusResponse.json()).toEqual({ error: "cwd query parameter is required" });
      expect(promptResponse.statusCode).toBe(400);
      expect(promptResponse.json()).toEqual({ error: "cwd field must be a string" });
      expect(bulkResponse.statusCode).toBe(400);
      expect(bulkResponse.json()).toEqual({ error: "cwd field must be a string" });
      expect(routeService.calls).toEqual([]);
      expect(routeService.bulkArchiveCalls).toEqual([]);
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("reads and pins global defaults with cwd context and rejects invalid selector payloads", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const service = new CapturingRouteSessionService();
    registerSessionRoutes(routeApp, service, new SessionEventHub());
    const cwd = resolve("/repo");
    const url = "/sessions/session-1/defaults";
    try {
      const read = await routeApp.inject({ method: "GET", url: `${url}?cwd=${encodeURIComponent(cwd)}` });
      expect(read.statusCode).toBe(200);
      expect(read.json()).toEqual({ defaultThinkingLevel: "high" });
      for (const defaults of [{ provider: "anthropic", modelId: "opus" }, { thinkingLevel: "max" }]) {
        const response = await routeApp.inject({ method: "POST", url, payload: { cwd, ...defaults } });
        expect(response.statusCode).toBe(200);
        expect(response.json()).toEqual({ defaultThinkingLevel: "high" });
      }
      expect(service.defaultsCalls).toEqual([
        { ref: { id: "session-1", cwd } },
        { ref: { id: "session-1", cwd }, defaults: { provider: "anthropic", modelId: "opus" } },
        { ref: { id: "session-1", cwd }, defaults: { thinkingLevel: "max" } },
      ]);
      for (const defaults of [{}, { provider: "anthropic" }, { modelId: "opus" }, { provider: " ", modelId: "opus" }, { thinkingLevel: "invalid" }, { thinkingLevel: null }, { thinkingLevel: "high", provider: "a", modelId: "b" }]) {
        const response = await routeApp.inject({ method: "POST", url, payload: { cwd, ...defaults } });
        expect(response.statusCode).toBe(400);
      }
      expect((await routeApp.inject({ method: "GET", url })).statusCode).toBe(400);
      expect((await routeApp.inject({ method: "POST", url, payload: { thinkingLevel: "high" } })).statusCode).toBe(400);
      expect(service.defaultsCalls).toHaveLength(3);
    } finally {
      await service.dispose();
      await routeApp.close();
    }
  });

  it("serves the full model catalog with per-model enabled state, forwarding workspace context", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    routeService.modelCatalogResponse = {
      scope: "manual",
      models: [
        { provider: "anthropic", id: "claude-opus-4-6", name: "Claude Opus", contextWindow: 200_000, enabled: true },
        { provider: "anthropic", id: "claude-sonnet-4-5", enabled: false },
      ],
    };
    registerSessionRoutes(routeApp, routeService, eventHub);

    try {
      const requestCwd = resolve("/repo");
      const response = await routeApp.inject({ method: "GET", url: `/sessions/session-1/models/catalog?cwd=${encodeURIComponent(requestCwd)}` });
      const missing = await routeApp.inject({ method: "GET", url: "/sessions/session-1/models/catalog" });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual(routeService.modelCatalogResponse);
      expect(routeService.modelCatalogCalls).toEqual([{ id: "session-1", cwd: requestCwd }]);
      expect(missing.statusCode).toBe(400);
      expect(missing.json()).toEqual({ error: "cwd query parameter is required" });
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("maps model catalog lookup failures to 404", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    routeService.modelCatalogError = new Error("Session not found");
    registerSessionRoutes(routeApp, routeService, eventHub);

    try {
      const response = await routeApp.inject({ method: "GET", url: `/sessions/session-1/models/catalog?cwd=${encodeURIComponent(resolve("/repo"))}` });

      expect(response.statusCode).toBe(404);
      expect(response.json()).toEqual({ error: "Session not found" });
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("forwards per-model enable edits and returns the updated catalog", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    routeService.setModelEnabledResponse = { scope: "manual", models: [{ provider: "anthropic", id: "claude-opus-4-6", enabled: false }] };
    registerSessionRoutes(routeApp, routeService, eventHub);

    try {
      const requestCwd = resolve("/repo");
      const response = await routeApp.inject({
        method: "POST",
        url: "/sessions/session-1/models/enabled",
        payload: { cwd: requestCwd, provider: "anthropic", modelId: "claude-opus-4-6", enabled: false },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual(routeService.setModelEnabledResponse);
      expect(routeService.setModelEnabledCalls).toEqual([{ lookup: { id: "session-1", cwd: requestCwd }, provider: "anthropic", modelId: "claude-opus-4-6", enabled: false }]);
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it.each(["all", "manual", "current"] as const)("forwards the %s model-scope preset and returns the updated catalog", async (mode) => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    routeService.setModelScopeResponse = { scope: mode === "all" ? "all" : "manual", models: [{ provider: "anthropic", id: "claude-opus-4-6", enabled: true }] };
    registerSessionRoutes(routeApp, routeService, eventHub);

    try {
      const requestCwd = resolve("/repo");
      const response = await routeApp.inject({
        method: "POST",
        url: "/sessions/session-1/models/scope",
        payload: { cwd: requestCwd, mode },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual(routeService.setModelScopeResponse);
      expect(routeService.setModelScopeCalls).toEqual([{ lookup: { id: "session-1", cwd: requestCwd }, mode }]);
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("rejects malformed model-scope presets before calling the service", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    registerSessionRoutes(routeApp, routeService, eventHub);

    try {
      const requestCwd = resolve("/repo");
      const missing = await routeApp.inject({ method: "POST", url: "/sessions/session-1/models/scope", payload: { cwd: requestCwd } });
      const invalid = await routeApp.inject({ method: "POST", url: "/sessions/session-1/models/scope", payload: { cwd: requestCwd, mode: "none" } });

      expect(missing.statusCode).toBe(400);
      expect(missing.json()).toEqual({ error: "mode field must be all, manual, or current" });
      expect(invalid.statusCode).toBe(400);
      expect(invalid.json()).toEqual({ error: "mode field must be all, manual, or current" });
      expect(routeService.setModelScopeCalls).toEqual([]);
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("rejects malformed enable edits before calling the service", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    registerSessionRoutes(routeApp, routeService, eventHub);

    try {
      const requestCwd = resolve("/repo");
      const missingEnabled = await routeApp.inject({
        method: "POST",
        url: "/sessions/session-1/models/enabled",
        payload: { cwd: requestCwd, provider: "anthropic", modelId: "claude-opus-4-6" },
      });
      const nonBooleanEnabled = await routeApp.inject({
        method: "POST",
        url: "/sessions/session-1/models/enabled",
        payload: { cwd: requestCwd, provider: "anthropic", modelId: "claude-opus-4-6", enabled: "yes" },
      });
      const missingModelId = await routeApp.inject({
        method: "POST",
        url: "/sessions/session-1/models/enabled",
        payload: { cwd: requestCwd, provider: "anthropic", enabled: true },
      });

      expect(missingEnabled.statusCode).toBe(400);
      expect(missingEnabled.json()).toEqual({ error: "enabled field must be a boolean" });
      expect(nonBooleanEnabled.statusCode).toBe(400);
      expect(nonBooleanEnabled.json()).toEqual({ error: "enabled field must be a boolean" });
      expect(missingModelId.statusCode).toBe(400);
      expect(missingModelId.json()).toEqual({ error: "modelId field must be a string" });
      expect(routeService.setModelEnabledCalls).toEqual([]);
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("maps a missing session on an enable edit to 404 and other failures to 400", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    registerSessionRoutes(routeApp, routeService, eventHub);

    try {
      const payload = { cwd: resolve("/repo"), provider: "anthropic", modelId: "claude-opus-4-6", enabled: true };
      routeService.setModelEnabledError = new Error("Session not found");
      const missing = await routeApp.inject({ method: "POST", url: "/sessions/session-1/models/enabled", payload });
      routeService.setModelEnabledError = new Error("Model not found: anthropic/nope");
      const unknown = await routeApp.inject({ method: "POST", url: "/sessions/session-1/models/enabled", payload });

      expect(missing.statusCode).toBe(404);
      expect(missing.json()).toEqual({ error: "Session not found" });
      expect(unknown.statusCode).toBe(400);
      expect(unknown.json()).toEqual({ error: "Model not found: anthropic/nope" });
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });


  it("omits thinking signatures from browser history without mutating service messages", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    const thinkingBlock = { type: "thinking", thinking: "private chain", thinkingSignature: "opaque-provider-payload", redacted: true };
    const message = { role: "assistant", content: [thinkingBlock, { type: "text", text: "visible answer" }] };
    routeService.messagesResponse = { messages: [message], start: 0, total: 1 };
    registerSessionRoutes(routeApp, routeService, eventHub);

    try {
      const response = await routeApp.inject({ method: "GET", url: `/sessions/session-1/messages?cwd=${encodeURIComponent("/repo")}&limit=20` });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({
        messages: [{ role: "assistant", content: [{ type: "thinking", thinking: "private chain", redacted: true }, { type: "text", text: "visible answer" }] }],
        start: 0,
        total: 1,
      });
      expect(thinkingBlock.thinkingSignature).toBe("opaque-provider-payload");
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("forwards prompt attachments and supports the save-attachments route", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    registerSessionRoutes(routeApp, routeService, eventHub);

    const attachments = [{ kind: "image", mimeType: "image/png", data: "QUJD", name: "shot.png" }];
    try {
      const promptResponse = await routeApp.inject({ method: "POST", url: "/sessions/session-1/prompt", payload: { cwd: "/repo", text: "look", attachments } });
      expect(promptResponse.statusCode).toBe(200);
      expect(routeService.calls.at(-1)).toEqual({ lookup: { id: "session-1", cwd: resolve("/repo") }, text: "look", attachments });

      const saveResponse = await routeApp.inject({ method: "POST", url: "/sessions/session-1/attachments", payload: { cwd: "/repo", attachments, folder: "uploads" } });
      expect(saveResponse.statusCode).toBe(200);
      expect(saveResponse.json()).toEqual({ attachments: [{ path: "uploads/shot.png", mimeType: "image/png", size: 3 }] });
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("passes cwd when per-session routes include workspace context", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    registerSessionRoutes(routeApp, routeService, eventHub);

    try {
      // The route normalizes the request cwd, so the service sees the resolved
      // absolute path (drive-qualified on Windows).
      const requestCwd = resolve("/repo");
      const statusResponse = await routeApp.inject({ method: "GET", url: `/sessions/session-1/status?cwd=${encodeURIComponent(requestCwd)}` });
      const promptResponse = await routeApp.inject({ method: "POST", url: "/sessions/session-1/prompt", payload: { cwd: requestCwd, text: "hello" } });

      expect(statusResponse.statusCode).toBe(200);
      expect(promptResponse.statusCode).toBe(200);
      expect(routeService.calls).toEqual([{ id: "session-1", cwd: requestCwd }, { lookup: { id: "session-1", cwd: requestCwd }, text: "hello" }]);
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("reloads a session through the reload route, forwarding workspace context", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    registerSessionRoutes(routeApp, routeService, eventHub);

    try {
      const requestCwd = resolve("/repo");
      const reloadResponse = await routeApp.inject({ method: "POST", url: "/sessions/session-1/reload", payload: { cwd: requestCwd } });

      expect(reloadResponse.statusCode).toBe(200);
      expect(reloadResponse.json()).toEqual({ reloaded: true });
      expect(routeService.reloadCalls).toEqual([{ id: "session-1", cwd: requestCwd }]);
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("maps reload failures to a mutation error status", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    routeService.reloadError = new Error("Stop current session activity before reloading");
    registerSessionRoutes(routeApp, routeService, eventHub);

    try {
      const reloadResponse = await routeApp.inject({ method: "POST", url: "/sessions/session-1/reload", payload: { cwd: "/repo" } });

      expect(reloadResponse.statusCode).toBe(400);
      expect(reloadResponse.json()).toEqual({ error: "Stop current session activity before reloading" });
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("renames a session through the name route and maps naming failures to a mutation error status", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    registerSessionRoutes(routeApp, routeService, eventHub);

    try {
      const requestCwd = resolve("/repo");
      const renameResponse = await routeApp.inject({ method: "POST", url: "/sessions/session-1/name", payload: { cwd: requestCwd, name: "  Release \n notes " } });

      expect(renameResponse.statusCode).toBe(200);
      expect(renameResponse.json()).toEqual({ accepted: true });
      expect(routeService.setSessionNameCalls).toEqual([{ lookup: { id: "session-1", cwd: requestCwd }, name: "  Release \n notes " }]);

      routeService.setSessionNameError = new Error("Session name cannot be empty");
      const rejectedResponse = await routeApp.inject({ method: "POST", url: "/sessions/session-1/name", payload: { cwd: requestCwd } });

      expect(rejectedResponse.statusCode).toBe(400);
      expect(rejectedResponse.json()).toEqual({ error: "Session name cannot be empty" });
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("projects images only on explicit reference opt-in for messages and both snapshots", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const hub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    const image = { type: "image", data: "AQID", mimeType: "image/png" };
    const message = { role: "assistant", content: [image, { type: "thinking", thinking: "working", thinkingSignature: "secret" }] };
    routeService.messagesResponse = { messages: [message], start: 0, total: 1 };
    routeService.streamSnapshotResponse = { seq: 7, partial: message };
    registerSessionRoutes(routeApp, routeService, hub);
    try {
      for (const route of ["messages", "transcript-snapshot", "stream-snapshot"]) {
        for (const mode of ["", "&media=inline", "&media=unknown", "&media=reference"]) {
          const response = await routeApp.inject({ method: "GET", url: `/sessions/session-1/${route}?cwd=/repo${mode}` });
          expect(response.statusCode).toBe(200);
          expect(response.body).not.toContain("secret");
          if (mode === "&media=reference") {
            expect(response.body).not.toContain(image.data);
            expect(response.body).toContain('"mediaId"');
            expect(response.body).toContain('"byteSize":3');
            const reference = hub.mediaIndex.reference(undefined, image);
            if (reference === undefined) throw new Error("Expected image reference");
            expect(hub.mediaIndex.get({ id: "session-1", cwd: "/repo" }, reference.mediaId)).toBeDefined();
            expect(hub.mediaIndex.get({ id: "session-1", cwd: "/other" }, reference.mediaId)).toBeUndefined();
          } else {
            expect(response.body).toContain(image.data);
            expect(response.body).not.toContain('"mediaId"');
          }
        }
      }
      expect(message.content).toEqual([image, { type: "thinking", thinking: "working", thinkingSignature: "secret" }]);
    } finally { await routeApp.close(); }
  });

  it("serves private immutable binary media and distinguishes invalid ids, misses, and failures", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const routeService = new CapturingRouteSessionService();
    const hub = new SessionEventHub();
    const data = Buffer.from([1, 2, 3]);
    const projected = hub.mediaIndex.reference({ id: "session-1", cwd: "/repo" }, { type: "image", data: data.toString("base64"), mimeType: "image/png" });
    if (projected === undefined) throw new Error("Expected image reference");
    const mediaId = projected.mediaId;
    routeService.mediaResponse = { data, mimeType: "image/png" };
    registerSessionRoutes(routeApp, routeService, hub);
    const url = `/sessions/session-1/media/${mediaId}?cwd=${encodeURIComponent(resolve("/repo"))}`;
    try {
      const response = await routeApp.inject({ method: "GET", url });
      expect(response.statusCode).toBe(200);
      expect(response.rawPayload).toEqual(data);
      expect(response.headers).toMatchObject({ "content-type": "image/png", "content-length": "3", "cache-control": "private, max-age=31536000, immutable", "x-content-type-options": "nosniff" });
      expect(routeService.mediaCalls).toEqual([{ lookup: { id: "session-1", cwd: resolve("/repo") }, mediaId }]);
      for (const invalid of ["bad", mediaId.toUpperCase(), "0".repeat(63), "0".repeat(65)]) {
        expect((await routeApp.inject({ method: "GET", url: `/sessions/session-1/media/${invalid}?cwd=/repo` })).statusCode).toBe(400);
      }
      expect((await routeApp.inject({ method: "GET", url: `/sessions/session-1/media/${mediaId}` })).statusCode).toBe(400);
      expect(routeService.mediaCalls).toHaveLength(1);
      routeService.mediaResponse = undefined;
      expect((await routeApp.inject({ method: "GET", url })).statusCode).toBe(404);
      routeService.mediaError = new Error("Session not found");
      expect((await routeApp.inject({ method: "GET", url })).statusCode).toBe(404);
      routeService.mediaError = new Error("disk failed");
      expect((await routeApp.inject({ method: "GET", url })).statusCode).toBe(500);
    } finally { await routeApp.close(); }
  });

  it("negotiates websocket projection from each subscriber's media query", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const hub = new SessionEventHub();
    registerSessionRoutes(routeApp, new CapturingRouteSessionService(), hub);
    await routeApp.ready();
    const inline = await routeApp.injectWS("/sessions/session-1/events?media=unknown");
    const reference = await routeApp.injectWS("/sessions/session-1/events?media=reference&cwd=ignored");
    try {
      const inlineFrame: Promise<unknown[]> = once(inline, "message");
      const referenceFrame: Promise<unknown[]> = once(reference, "message");
      const image = { type: "image", data: "AQID", mimeType: "image/png" };
      hub.publish("session-1", { type: "tool.end", toolName: "read", toolCallId: "call", text: "[image]", content: [image], isError: false }, { id: "session-1", cwd: "/repo" });
      const [legacyPayload] = await inlineFrame;
      const [referencePayload] = await referenceFrame;
      expect(JSON.parse(String(legacyPayload))).toMatchObject({ content: [image], seq: 1 });
      expect(JSON.parse(String(referencePayload))).toMatchObject({ content: [hub.mediaIndex.reference({ id: "session-1", cwd: "/repo" }, image)], seq: 1 });
      expect(String(referencePayload)).not.toContain(image.data);
    } finally {
      inline.terminate();
      reference.terminate();
      await routeApp.close();
    }
  });

  it.each([false, true])("identifies the joined daemon and delivers only permitted extension text (enabled: %s)", async (extensionDisplayEnabled) => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const hub = new SessionEventHub();
    const fake = fakeRuntime();
    const routeService = new PiSessionService(hub, {
      agentDir: TEST_AGENT_DIR,
      modelRuntime: testModelRuntime,
      sessionManager: sessionGateway([sessionRecord(fake.session.sessionId)]),
      archiveStore: emptyArchiveStore(),
      createAgentRuntime: runtimeCreator(fake.runtime),
      extensionDisplayEnabled,
    });
    registerSessionRoutes(routeApp, routeService, hub);
    const path = `/sessions/${fake.session.sessionId}`;
    const query = `?cwd=${encodeURIComponent(resolve(fake.runtime.cwd))}&media=reference`;
    try {
      const initial = await routeApp.inject({ method: "GET", url: `${path}/stream-snapshot${query}` });
      expect(initial.statusCode).toBe(200);
      const ui = fake.session.extensionRunner.getUIContext();
      ui.setWidget("task", ["old"]);
      // A gateway can finish the HTTP catch-up before its upstream socket joins.
      const snapshot = await routeApp.inject({ method: "GET", url: `${path}/transcript-snapshot${query}` });
      const { streamSource, seq: priorSeq } = snapshot.json<SessionStreamSnapshot>();
      expect(streamSource).toBeTypeOf("string");
      const clearSeq = extensionDisplayEnabled ? priorSeq + 1 : priorSeq;
      ui.setWidget("task", undefined);
      let joined!: Promise<unknown[]>;
      const socket = await routeApp.injectWS(`${path}/events${query}`, {}, {
        onInit(ws) { joined = once(ws, "message"); },
      });
      try {
        const [join] = await joined;
        expect(JSON.parse(String(join))).toEqual({ type: "session.join", streamSource, seq: clearSeq });
        if (!extensionDisplayEnabled) {
          expect(snapshot.json()).not.toHaveProperty("extensionDisplay");
          return;
        }
        const frame: Promise<unknown[]> = once(socket, "message");
        ui.setWidget("task", ["checking"]);
        const [payload] = await frame;
        const entries = [{ key: "task", placement: "aboveEditor", text: "checking" }];
        const seq = clearSeq + 1;
        expect(JSON.parse(String(payload))).toEqual({ type: "extension.display", entries, seq });
        for (const route of ["stream-snapshot", "transcript-snapshot"]) {
          const response = await routeApp.inject({ method: "GET", url: `${path}/${route}${query}` });
          expect(response.json()).toMatchObject({ seq, streamSource, extensionDisplay: entries });
        }
      } finally { socket.terminate(); }
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("returns the join-time stream snapshot, forwarding workspace context", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    routeService.streamSnapshotResponse = { seq: 7, partial: { role: "assistant", content: [{ type: "text", text: "partial" }] } };
    registerSessionRoutes(routeApp, routeService, eventHub);

    try {
      const requestCwd = resolve("/repo");
      const response = await routeApp.inject({ method: "GET", url: `/sessions/session-1/stream-snapshot?cwd=${encodeURIComponent(requestCwd)}` });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ seq: 7, partial: { role: "assistant", content: [{ type: "text", text: "partial" }] } });
      expect(routeService.streamSnapshotCalls).toEqual([{ id: "session-1", cwd: requestCwd }]);
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("returns a transcript snapshot with workspace and limit forwarding", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const routeService = new CapturingRouteSessionService();
    registerSessionRoutes(routeApp, routeService, new SessionEventHub());
    try {
      const response = await routeApp.inject({ method: "GET", url: `/sessions/session-1/transcript-snapshot?cwd=${encodeURIComponent(resolve("/repo"))}&limit=25` });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ page: routeService.messagesResponse, status: { sessionId: "session-1" }, seq: 0, partial: null });
      expect(routeService.transcriptSnapshotCalls).toEqual([{ lookup: { id: "session-1", cwd: resolve("/repo") }, page: { limit: 25 } }]);
      routeService.transcriptSnapshot = () => Promise.reject(new Error("Session not found"));
      expect((await routeApp.inject({ method: "GET", url: "/sessions/missing/transcript-snapshot?cwd=/repo" })).statusCode).toBe(404);
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("maps stream-snapshot lookup failures to 404", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    routeService.streamSnapshot = () => Promise.reject(new Error("Session not found"));
    registerSessionRoutes(routeApp, routeService, eventHub);

    try {
      const response = await routeApp.inject({ method: "GET", url: `/sessions/missing/stream-snapshot?cwd=${encodeURIComponent("/repo")}` });

      expect(response.statusCode).toBe(404);
      expect(response.json()).toEqual({ error: "Session not found" });
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("validates and forwards queue message mutations with workspace context", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const routeService = new CapturingRouteSessionService();
    registerSessionRoutes(routeApp, routeService, new SessionEventHub());
    const calls: unknown[] = [];
    routeService.mutateQueueMessage = (ref, mutation) => {
      calls.push({ ref, mutation });
      return routeService.clearQueue(ref);
    };
    try {
      const mutation = { action: "toggle", index: 0, expectedQueue: [{ kind: "steer", text: "original" }] };
      const response = await routeApp.inject({ method: "POST", url: "/sessions/session-1/queue/message", payload: { cwd: "/repo", ...mutation } });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ sessionId: "session-1", queuedMessages: [] });
      expect(calls).toEqual([{ ref: { id: "session-1", cwd: resolve("/repo") }, mutation }]);
      const invalid = await routeApp.inject({ method: "POST", url: "/sessions/session-1/queue/message", payload: { cwd: "/repo", ...mutation, index: 0.5 } });
      expect(invalid.statusCode).toBe(400);
      expect(calls).toHaveLength(1);
      routeService.clearQueueError = new Error("Queued messages changed; refresh the queue and try again");
      const stale = await routeApp.inject({ method: "POST", url: "/sessions/session-1/queue/message", payload: { cwd: "/repo", ...mutation } });
      expect(stale.statusCode).toBe(400);
      expect(stale.json()).toEqual({ error: "Queued messages changed; refresh the queue and try again" });
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("clears a session queue with workspace context and returns fresh status", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    registerSessionRoutes(routeApp, routeService, eventHub);

    try {
      const requestCwd = resolve("/repo");
      const response = await routeApp.inject({ method: "POST", url: "/sessions/session-1/queue/clear", payload: { cwd: requestCwd } });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({
        sessionId: "session-1",
        isStreaming: true,
        isCompacting: false,
        isBashRunning: false,
        pendingMessageCount: 0,
        queuedMessages: [],
        tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        cost: 0,
      });
      expect(routeService.clearQueueCalls).toEqual([{ id: "session-1", cwd: requestCwd }]);
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("dismisses a session warning with workspace context and returns fresh status", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    registerSessionRoutes(routeApp, routeService, eventHub);

    try {
      const requestCwd = resolve("/repo");
      const response = await routeApp.inject({ method: "POST", url: "/sessions/session-1/warnings/dismiss", payload: { cwd: requestCwd, dismissId: "anthropicExtraUsage" } });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ sessionId: "session-1" });
      expect(routeService.dismissWarningCalls).toEqual([{ lookup: { id: "session-1", cwd: requestCwd }, dismissId: "anthropicExtraUsage" }]);
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("rejects a warning dismiss without a dismissId", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    registerSessionRoutes(routeApp, routeService, eventHub);

    try {
      const response = await routeApp.inject({ method: "POST", url: "/sessions/session-1/warnings/dismiss", payload: { cwd: "/repo" } });

      expect(response.statusCode).toBe(400);
      expect(routeService.dismissWarningCalls).toEqual([]);
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("maps archived queue-clear failures to a mutation error", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    routeService.clearQueueError = new Error("Archived sessions are read-only. Restore the session to continue.");
    registerSessionRoutes(routeApp, routeService, eventHub);

    try {
      const requestCwd = resolve("/repo");
      const response = await routeApp.inject({ method: "POST", url: "/sessions/session-1/queue/clear", payload: { cwd: requestCwd } });

      expect(response.statusCode).toBe(400);
      expect(response.json()).toEqual({ error: "Archived sessions are read-only. Restore the session to continue." });
      expect(routeService.clearQueueCalls).toEqual([{ id: "session-1", cwd: requestCwd }]);
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("normalizes cleanup requests for preview and execute routes", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    registerSessionRoutes(routeApp, routeService, eventHub);

    try {
      const previewResponse = await routeApp.inject({ method: "POST", url: "/sessions/cleanup/preview", payload: { archiveIdleDays: 30, deleteArchivedDays: null, projectCwds: ["/repo-a", "/repo-a"] } });
      const executeResponse = await routeApp.inject({ method: "POST", url: "/sessions/cleanup", payload: { archiveIdleDays: null, deleteArchivedDays: 7, projectCwds: ["/repo-b"] } });

      expect(previewResponse.statusCode).toBe(200);
      expect(executeResponse.statusCode).toBe(200);
      expect(routeService.cleanupPreviewCalls).toEqual([{ thresholds: { archiveIdleDays: 30 }, projectCwds: ["/repo-a"] }]);
      expect(routeService.cleanupCalls).toEqual([{ thresholds: { deleteArchivedDays: 7 }, projectCwds: ["/repo-b"] }]);
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("rejects invalid cleanup thresholds before calling the service", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    registerSessionRoutes(routeApp, routeService, eventHub);

    try {
      const response = await routeApp.inject({ method: "POST", url: "/sessions/cleanup", payload: { archiveIdleDays: -1 } });

      expect(response.statusCode).toBe(400);
      expect(response.json()).toEqual({ error: "archiveIdleDays field must be a non-negative integer" });
      expect(routeService.cleanupCalls).toEqual([]);
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("routes bulk archive and delete requests with normalized session refs", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    registerSessionRoutes(routeApp, routeService, eventHub);

    try {
      const requestCwd = resolve("/repo");
      const archiveResponse = await routeApp.inject({ method: "POST", url: "/sessions/bulk/archive", payload: { sessions: [{ id: "s1", cwd: requestCwd }, { id: "s2", cwd: requestCwd }] } });
      const deleteResponse = await routeApp.inject({ method: "POST", url: "/sessions/bulk/delete-archived", payload: { sessions: [{ id: "s1", cwd: requestCwd }] } });

      expect(archiveResponse.statusCode).toBe(200);
      expect(archiveResponse.json()).toMatchObject({ archived: true, archivedSessionIds: ["s1", "s2"], failures: [] });
      expect(deleteResponse.statusCode).toBe(200);
      expect(deleteResponse.json()).toMatchObject({ deleted: true, deletedSessionIds: ["s1"], failures: [] });
      expect(routeService.bulkArchiveCalls).toEqual([[{ id: "s1", cwd: requestCwd }, { id: "s2", cwd: requestCwd }]]);
      expect(routeService.bulkDeleteCalls).toEqual([[{ id: "s1", cwd: requestCwd }]]);
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("forwards a create's optional correlation token alongside the normalized cwd", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    registerSessionRoutes(routeApp, routeService, eventHub);

    try {
      const requestCwd = resolve("/repo");
      const withToken = await routeApp.inject({ method: "POST", url: "/sessions", payload: { cwd: requestCwd, startupToken: "pending-session-3-k2x9" } });
      const withoutToken = await routeApp.inject({ method: "POST", url: "/sessions", payload: { cwd: requestCwd } });
      // An older browser, or any non-browser caller, sends no token; and a
      // malformed one must not reach the service as a label it would echo.
      const malformedToken = await routeApp.inject({ method: "POST", url: "/sessions", payload: { cwd: requestCwd, startupToken: 7 } });

      expect(withToken.statusCode).toBe(200);
      expect(withoutToken.statusCode).toBe(200);
      expect(malformedToken.statusCode).toBe(400);
      expect(malformedToken.json()).toEqual({ error: "startupToken field must be a string" });
      expect(routeService.startCalls).toEqual([
        { cwd: requestCwd, startupToken: "pending-session-3-k2x9" },
        { cwd: requestCwd, startupToken: undefined },
      ]);
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });

  it("rejects malformed bulk mutation bodies before calling the service", async () => {
    const routeApp = Fastify({ logger: false });
    await routeApp.register(fastifyWebsocket);
    const eventHub = new SessionEventHub();
    const routeService = new CapturingRouteSessionService();
    registerSessionRoutes(routeApp, routeService, eventHub);

    try {
      const response = await routeApp.inject({ method: "POST", url: "/sessions/bulk/archive", payload: { sessions: [{ cwd: "/repo" }] } });

      expect(response.statusCode).toBe(400);
      expect(response.json()).toEqual({ error: "id field must be a string" });
      expect(routeService.bulkArchiveCalls).toEqual([]);
    } finally {
      await routeService.dispose();
      await routeApp.close();
    }
  });
});

class CapturingRouteSessionService implements SessionRouteService {
  defaultsCalls: { ref: SessionRouteRef; defaults?: import("../../shared/apiTypes.js").SessionDefaultsUpdate }[] = [];
  getSessionDefaults(ref: SessionRouteRef): Promise<import("../../shared/apiTypes.js").SessionDefaults> {
    this.defaultsCalls.push({ ref });
    return Promise.resolve({ defaultThinkingLevel: "high" });
  }
  setSessionDefaults(ref: SessionRouteRef, defaults: import("../../shared/apiTypes.js").SessionDefaultsUpdate): Promise<import("../../shared/apiTypes.js").SessionDefaults> {
    this.defaultsCalls.push({ ref, defaults });
    return Promise.resolve({ defaultThinkingLevel: "high" });
  }
  readonly calls: unknown[] = [];
  readonly reloadCalls: SessionRouteRef[] = [];
  readonly setSessionNameCalls: { lookup: SessionRouteRef; name: unknown }[] = [];
  setSessionNameError: Error | undefined;
  readonly clearQueueCalls: SessionRouteRef[] = [];
  readonly dismissWarningCalls: { lookup: SessionRouteRef; dismissId: string }[] = [];
  readonly notificationInboxCalls: SessionRef[] = [];
  readonly markUnreadCalls: { sessionId: string; cwd: string }[] = [];
  readonly acknowledgeUnreadCalls: { sessionId: string; request: SessionUnreadAcknowledgeRequest }[] = [];
  readonly unreadCatalogResponse: SessionUnreadCatalogSnapshot = { catalogId: "catalog-test", catalogRevision: 1, sessions: [] };
  readonly dismissNotificationCalls: { ref: SessionRef; request: Omit<SessionNotificationDismissRequest, "cwd"> }[] = [];
  readonly dismissAllNotificationCalls: { ref: SessionRef; request: Omit<SessionNotificationDismissAllRequest, "cwd"> }[] = [];
  dismissWarningError: Error | undefined;
  unreadError: Error | undefined;
  messagesResponse: MessagePage = { messages: [], start: 0, total: 0 };
  mediaResponse: SessionMedia | undefined;
  mediaError: Error | undefined;
  readonly mediaCalls: { lookup: SessionRouteRef; mediaId: string }[] = [];
  streamSnapshotResponse: SessionStreamSnapshot = { seq: 0, partial: null };
  readonly streamSnapshotCalls: SessionRouteRef[] = [];
  readonly cleanupPreviewCalls: NormalizedSessionCleanupRequest[] = [];
  readonly cleanupCalls: NormalizedSessionCleanupRequest[] = [];
  readonly bulkArchiveCalls: SessionBulkMutationRef[][] = [];
  readonly bulkDeleteCalls: SessionBulkMutationRef[][] = [];
  readonly navigateTreeCalls: { lookup: SessionRouteRef; request: SessionTreeNavigateRequest }[] = [];
  readonly forkFromTreeCalls: { lookup: SessionRouteRef; request: SessionTreeForkRequest }[] = [];
  forkFromTreeError: Error | undefined;
  readonly submitAskCalls: { lookup: SessionRouteRef; askId: string; submission: AskUserSubmission }[] = [];
  readonly cancelAskCalls: { lookup: SessionRouteRef; askId: string }[] = [];
  readonly answerDialogCalls: { lookup: SessionRouteRef; dialogId: string; value: ExtensionDialogAnswer }[] = [];
  readonly cancelDialogCalls: { lookup: SessionRouteRef; dialogId: string }[] = [];
  readonly startCalls: { cwd: string; startupToken: string | undefined }[] = [];
  askError: Error | undefined;
  dialogError: Error | undefined;
  reloadError: Error | undefined;
  clearQueueError: Error | undefined;

  submitAsk(lookup: SessionRouteRef, askId: string, submission: AskUserSubmission): Promise<SessionStatus> {
    if (this.askError !== undefined) return Promise.reject(this.askError);
    this.submitAskCalls.push({ lookup, askId, submission });
    return Promise.resolve(idleStatus(lookup));
  }

  cancelAsk(lookup: SessionRouteRef, askId: string): Promise<SessionStatus> {
    if (this.askError !== undefined) return Promise.reject(this.askError);
    this.cancelAskCalls.push({ lookup, askId });
    return Promise.resolve(idleStatus(lookup));
  }

  answerDialog(lookup: SessionRouteRef, dialogId: string, value: ExtensionDialogAnswer): Promise<ExtensionDialogCloseResponse> {
    if (this.dialogError !== undefined) return Promise.reject(this.dialogError);
    this.answerDialogCalls.push({ lookup, dialogId, value });
    return Promise.resolve({ result: "closed", sessionStatus: idleStatus(lookup) });
  }

  cancelDialog(lookup: SessionRouteRef, dialogId: string): Promise<ExtensionDialogCloseResponse> {
    if (this.dialogError !== undefined) return Promise.reject(this.dialogError);
    this.cancelDialogCalls.push({ lookup, dialogId });
    return Promise.resolve({ result: "stale", sessionStatus: idleStatus(lookup) });
  }

  cleanupPreview(request: NormalizedSessionCleanupRequest): Promise<SessionCleanupPreviewResponse> {
    this.cleanupPreviewCalls.push(request);
    return Promise.resolve({ generatedAt: "2026-06-25T00:00:00.000Z", thresholds: request.thresholds, projects: [], totals: { archiveCount: 0, deleteCount: 0 } });
  }

  cleanup(request: NormalizedSessionCleanupRequest): Promise<SessionCleanupExecuteResponse> {
    this.cleanupCalls.push(request);
    return Promise.resolve({ generatedAt: "2026-06-25T00:00:00.000Z", thresholds: request.thresholds, projects: [], totals: { archiveCount: 0, deleteCount: 0 }, archivedSessionIds: [], deletedSessionIds: [] });
  }

  archiveMany(refs: readonly SessionBulkMutationRef[]): Promise<SessionBulkArchiveResponse> {
    this.bulkArchiveCalls.push([...refs]);
    return Promise.resolve({ archived: true, archivedSessionIds: refs.map((ref) => ref.id), failures: [], generatedAt: "2026-06-25T00:00:00.000Z" });
  }

  deleteArchivedMany(refs: readonly SessionBulkMutationRef[]): Promise<SessionBulkDeleteArchivedResponse> {
    this.bulkDeleteCalls.push([...refs]);
    return Promise.resolve({ deleted: true, deletedSessionIds: refs.map((ref) => ref.id), failures: [], generatedAt: "2026-06-25T00:00:00.000Z" });
  }

  reload(lookup: SessionRouteRef): Promise<void> {
    this.reloadCalls.push(lookup);
    if (this.reloadError !== undefined) return Promise.reject(this.reloadError);
    return Promise.resolve();
  }

  setSessionName(lookup: SessionRouteRef, name: unknown): Promise<void> {
    this.setSessionNameCalls.push({ lookup, name });
    if (this.setSessionNameError !== undefined) return Promise.reject(this.setSessionNameError);
    return Promise.resolve();
  }

  dispose(): Promise<void> {
    return Promise.resolve();
  }

  notificationCatalog() {
    return { daemonInstanceId: "daemon-test", catalogRevision: 0, sessions: [] };
  }

  unreadCatalog(): Promise<SessionUnreadCatalogSnapshot> {
    return this.unreadError === undefined
      ? Promise.resolve(this.unreadCatalogResponse)
      : Promise.reject(this.unreadError);
  }

  markUnread(sessionId: string, cwd: string): Promise<SessionUnreadCatalogSnapshot> {
    this.markUnreadCalls.push({ sessionId, cwd });
    return this.unreadCatalog();
  }

  acknowledgeUnread(sessionId: string, request: SessionUnreadAcknowledgeRequest): Promise<SessionUnreadCatalogSnapshot> {
    this.acknowledgeUnreadCalls.push({ sessionId, request });
    return this.unreadError === undefined
      ? Promise.resolve(this.unreadCatalogResponse)
      : Promise.reject(this.unreadError);
  }

  notificationInbox(ref: SessionRef): SessionNotificationInboxSnapshot {
    this.notificationInboxCalls.push(ref);
    return notificationSnapshot(ref);
  }

  dismissNotification(ref: SessionRef, request: Omit<SessionNotificationDismissRequest, "cwd">): SessionNotificationInboxSnapshot {
    this.dismissNotificationCalls.push({ ref, request });
    return notificationSnapshot(ref);
  }

  dismissAllNotifications(ref: SessionRef, request: Omit<SessionNotificationDismissAllRequest, "cwd">): SessionNotificationInboxSnapshot {
    this.dismissAllNotificationCalls.push({ ref, request });
    return notificationSnapshot(ref);
  }

  list(): never { throw unusedRouteMethod("list"); }

  start(cwd: string, options?: { startupToken?: string }): Promise<ClientSession> {
    this.startCalls.push({ cwd, startupToken: options?.startupToken });
    return Promise.resolve({ id: "session-1", path: "/tmp/session-1.jsonl", cwd, created: "2026-06-25T00:00:00.000Z", modified: "2026-06-25T00:00:00.000Z", messageCount: 0, firstMessage: "" });
  }

  dismissWarning(lookup: SessionRouteRef, dismissId: string): Promise<SessionStatus> {
    this.dismissWarningCalls.push({ lookup, dismissId });
    if (this.dismissWarningError !== undefined) return Promise.reject(this.dismissWarningError);
    return Promise.resolve({
      sessionId: lookup.id,
      isStreaming: false,
      isCompacting: false,
      isBashRunning: false,
      pendingMessageCount: 0,
      queuedMessages: [],
      tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      cost: 0,
    });
  }

  mutateQueueMessage(lookup: SessionRouteRef, mutation: Parameters<SessionRouteService["mutateQueueMessage"]>[1]): Promise<SessionStatus> {
    void mutation;
    return this.clearQueue(lookup);
  }

  clearQueue(lookup: SessionRouteRef): Promise<SessionStatus> {
    this.clearQueueCalls.push(lookup);
    if (this.clearQueueError !== undefined) return Promise.reject(this.clearQueueError);
    return Promise.resolve({
      sessionId: lookup.id,
      isStreaming: true,
      isCompacting: false,
      isBashRunning: false,
      pendingMessageCount: 0,
      queuedMessages: [],
      tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      cost: 0,
    });
  }

  messages(): Promise<MessagePage> {
    return Promise.resolve(this.messagesResponse);
  }

  media(lookup: SessionRouteRef, mediaId: string): Promise<SessionMedia | undefined> {
    this.mediaCalls.push({ lookup, mediaId });
    return this.mediaError === undefined ? Promise.resolve(this.mediaResponse) : Promise.reject(this.mediaError);
  }

  status(lookup: SessionRouteRef) {
    this.calls.push(lookup);
    return Promise.resolve({
      sessionId: lookup.id,
      isStreaming: false,
      isCompacting: false,
      isBashRunning: false,
      pendingMessageCount: 0,
      queuedMessages: [],
      tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      cost: 0,
    });
  }

  readonly transcriptSnapshotCalls: { lookup: SessionRouteRef; page?: { limit?: number } }[] = [];
  async transcriptSnapshot(lookup: SessionRouteRef, page?: { limit?: number }) {
    this.transcriptSnapshotCalls.push({ lookup, ...(page === undefined ? {} : { page }) });
    return { page: this.messagesResponse, status: await this.status(lookup), ...this.streamSnapshotResponse };
  }

  streamSnapshot(lookup: SessionRouteRef): Promise<SessionStreamSnapshot> {
    this.streamSnapshotCalls.push(lookup);
    return Promise.resolve(this.streamSnapshotResponse);
  }

  availableModels(): Promise<[]> { return Promise.resolve([]); }
  modelCatalogCalls: SessionRouteRef[] = [];
  modelCatalogResponse: SessionModelCatalogResponse = { scope: "all", models: [] };
  modelCatalogError: Error | undefined;
  modelCatalog(lookup: SessionRouteRef): Promise<SessionModelCatalogResponse> {
    this.modelCatalogCalls.push(lookup);
    if (this.modelCatalogError !== undefined) return Promise.reject(this.modelCatalogError);
    return Promise.resolve(this.modelCatalogResponse);
  }
  setModelEnabledCalls: { lookup: SessionRouteRef; provider: string; modelId: string; enabled: boolean }[] = [];
  setModelEnabledResponse: SessionModelCatalogResponse = { scope: "all", models: [] };
  setModelEnabledError: Error | undefined;
  setModelEnabled(lookup: SessionRouteRef, provider: string, modelId: string, enabled: boolean): Promise<SessionModelCatalogResponse> {
    this.setModelEnabledCalls.push({ lookup, provider, modelId, enabled });
    if (this.setModelEnabledError !== undefined) return Promise.reject(this.setModelEnabledError);
    return Promise.resolve(this.setModelEnabledResponse);
  }
  setModelScopeCalls: { lookup: SessionRouteRef; mode: SessionModelScopeMode }[] = [];
  setModelScopeResponse: SessionModelCatalogResponse = { scope: "all", models: [] };
  setModelScopeError: Error | undefined;
  setModelScope(lookup: SessionRouteRef, mode: SessionModelScopeMode): Promise<SessionModelCatalogResponse> {
    this.setModelScopeCalls.push({ lookup, mode });
    if (this.setModelScopeError !== undefined) return Promise.reject(this.setModelScopeError);
    return Promise.resolve(this.setModelScopeResponse);
  }
  setModel(): never { throw unusedRouteMethod("setModel"); }
  cycleModel(): never { throw unusedRouteMethod("cycleModel"); }
  availableThinkingLevels(): Promise<[]> { return Promise.resolve([]); }
  setThinkingLevel(): never { throw unusedRouteMethod("setThinkingLevel"); }
  cycleThinkingLevel(): never { throw unusedRouteMethod("cycleThinkingLevel"); }
  commands(): Promise<[]> { return Promise.resolve([]); }

  prompt(lookup: SessionRouteRef, text: unknown, _streamingBehavior?: unknown, attachments?: unknown): Promise<void> {
    this.calls.push(attachments === undefined ? { lookup, text } : { lookup, text, attachments });
    return Promise.resolve();
  }

  saveAttachments(_lookup: SessionRouteRef, attachments: unknown, folder?: string) {
    const list = Array.isArray(attachments) ? attachments : [];
    return Promise.resolve(list.map((attachment: { mimeType: string; data: string; name?: string }) => ({
      path: `${folder ?? ".pi-web/attachments"}/${attachment.name ?? "file.png"}`,
      mimeType: attachment.mimeType,
      size: Buffer.from(attachment.data, "base64").byteLength,
    })));
  }

  shell(): never { throw unusedRouteMethod("shell"); }
  runCommand(): never { throw unusedRouteMethod("runCommand"); }
  respondToCommand(): never { throw unusedRouteMethod("respondToCommand"); }
  navigateTree(lookup: SessionRouteRef, request: SessionTreeNavigateRequest): Promise<SessionTreeNavigateResult> {
    this.navigateTreeCalls.push({ lookup, request });
    return Promise.resolve({ cancelled: false, editorText: "edit this" });
  }
  forkFromTree(lookup: SessionRouteRef, request: SessionTreeForkRequest): Promise<SessionTreeForkResult> {
    if (this.forkFromTreeError !== undefined) return Promise.reject(this.forkFromTreeError);
    this.forkFromTreeCalls.push({ lookup, request });
    return Promise.resolve({
      cancelled: false,
      session: {
        id: "session-1-fork",
        cwd: "/workspace",
        path: "/sessions/session-1-fork.jsonl",
        created: "2026-01-01T00:00:00.000Z",
        modified: "2026-01-01T00:01:00.000Z",
        messageCount: 3,
        firstMessage: "",
      } satisfies SessionInfo,
      promptDraft: "draft this",
    });
  }
  abort(): never { throw unusedRouteMethod("abort"); }
  stop(): never { throw unusedRouteMethod("stop"); }
  archive(): never { throw unusedRouteMethod("archive"); }
  archiveTree(): never { throw unusedRouteMethod("archiveTree"); }
  restore(): never { throw unusedRouteMethod("restore"); }

  detachParent(): never { throw unusedRouteMethod("detachParent"); }
}

class RejectingSessionManager implements PiSessionManagerGateway {
  readonly calls = { create: 0, list: 0, listAll: 0, open: 0 };

  list() {
    this.calls.list += 1;
    return Promise.resolve([]);
  }

  create(): never {
    this.calls.create += 1;
    throw new Error("Session manager should not create sessions for invalid prompt payloads");
  }

  listAll() {
    this.calls.listAll += 1;
    return Promise.resolve([]);
  }

  resolveSessionFile() {
    return Promise.resolve(undefined);
  }

  invalidateSessionFile() {
    /* no memo to drop in this fake */
  }

  open(): never {
    this.calls.open += 1;
    throw new Error("Session manager should not open sessions for invalid prompt payloads");
  }
}

function notificationSnapshot(ref: SessionRef): SessionNotificationInboxSnapshot {
  return {
    daemonInstanceId: "daemon-test",
    catalogRevision: 0,
    summary: { sessionId: ref.id, cwd: ref.cwd, inboxRevision: 0, retainedCount: 0, discardedCount: 0 },
    notifications: [],
    dismissThrough: { order: 0, overflowWatermark: 0 },
  };
}

function idleStatus(lookup: SessionRouteRef): SessionStatus {
  return {
    sessionId: lookup.id,
    isStreaming: false,
    isCompacting: false,
    isBashRunning: false,
    pendingMessageCount: 0,
    queuedMessages: [],
    tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    cost: 0,
  };
}

function unusedRouteMethod(name: string): Error {
  return new Error(`Route test did not expect ${name} to be called`);
}

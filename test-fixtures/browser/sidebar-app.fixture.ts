import type { Page, Route, WebSocketRoute } from "@playwright/test";
import { PI_WEB_PLUGIN_LIFECYCLE_VERSION } from "../../src/shared/apiTypes";

export const timestamp = "2026-01-01T00:00:00Z";
export const projects = ["alpha", "beta"].map((id) => ({
  id, name: id === "alpha" ? "Alpha" : "Beta", path: `/fixture/${id}`, createdAt: timestamp,
}));
export const workspaces = projects.map(({ id, path }) => ({ id: `main-${id}`, projectId: id, path, label: `${id} workspace`, isMain: true, effectiveConfig: {} }));
const packageName = "@jmfederico/pi-web";
const themeCatalog = { themes: [], themePairs: [] };
const apiResponses: Record<string, unknown> = {
  "/api/config": {
    path: "/fixture/config.json", exists: false, config: {}, effectiveConfig: {},
    envOverrides: { host: false, port: false, allowedHosts: false, spawnSessions: false, subsessions: false, askUser: false },
  },
  "/api/machines": { machines: [{ id: "local", name: "Fixture machine", kind: "local", createdAt: timestamp, updatedAt: timestamp }] },
  "/api/machines/local/health": { machineId: "local", ok: true, checkedAt: timestamp },
  "/api/machines/local/runtime": { machineId: "local", ok: true, checkedAt: timestamp, capabilities: [] },
  "/api/machines/local/status": { epochId: "fixture", revision: 0, generatedAt: timestamp, machine: {}, projects: {}, workspaces: {}, unattributed: {} },
  "/api/machines/local/projects": projects,
  ...Object.fromEntries(workspaces.map((workspace) => [`/api/machines/local/projects/${workspace.projectId}/workspaces`, {
    projectId: workspace.projectId, status: "folder", diagnostics: [], workspaces: [workspace],
  }])),
  "/api/machines/local/sessions": [],
  "/api/machines/local/sessions/unread": { catalogId: "fixture", catalogRevision: 0, sessions: [] },
  "/api/machines/local/notices": { daemonInstanceId: "fixture", revision: 0, notices: [] },
  "/api/pi-web/status": {
    packageName, generatedAt: timestamp, release: { packageName, updateAvailable: false }, commands: {}, messages: [],
    components: {
      web: { component: "web", label: "Web", available: true, stale: false },
      sessiond: { component: "sessiond", label: "Session daemon", available: true, stale: false },
    },
  },
  "/api/themes": themeCatalog,
  "/api/theme": { catalog: themeCatalog, stylesheets: [] },
};

export async function serveSidebarManifest(page: Page, pluginEnabled: () => boolean, options?: { module?: string; withFixturePlugin?: boolean; includeStandard?: boolean; withWorkflows?: boolean }) {
  await page.route("**/pi-web-plugins/manifest.json", (route) => route.fulfill({ json: {
    lifecycleVersion: PI_WEB_PLUGIN_LIFECYCLE_VERSION, terminalMode: "recovery-disabled",
    plugins: [
      ...(options?.includeStandard !== false ? [{ id: "standard-sidebar", module: "standard-sidebar-plugin.js" }] : []),
      ...(options?.withWorkflows === true ? [{ id: "workflows", module: "workflows-plugin.js", machineSpecific: true, backendRevision: "fixture-r1", pairedRequestVersion: 1 }] : []),
      ...(pluginEnabled() ? [
        { id: "fixture-sidebar", module: options?.module ?? "primary-sidebar-plugin.js" },
        ...(options?.withFixturePlugin === true ? [{ id: "fixture-labels", module: "primary-sidebar-plugin.js" }] : []),
      ] : []),
    ],
  } }));
}

// Run the actual application startup, manifest loader, and browser routing.
// Only the gateway/daemon responses are fake; nothing reaches a live daemon.
export async function serveFixture(page: Page, pluginEnabled: () => boolean, options?: Parameters<typeof serveSidebarManifest>[2] & { api?: (route: Route, path: string) => Promise<boolean>; realtime?: (socket: WebSocketRoute) => void }) {
  await page.routeWebSocket("**/api/machines/local/events", (socket) => {
    socket.send(JSON.stringify({ type: "machine.status", status: apiResponses["/api/machines/local/status"] }));
    options?.realtime?.(socket);
  });
  await serveSidebarManifest(page, pluginEnabled, options);
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (await options?.api?.(route, path) === true) return;
    if (request.method() !== "GET") throw new Error(`Unexpected fixture request: ${request.method()} ${path}`);
    if (path.startsWith("/api/machines/local/navigation/projects")) {
      await route.fulfill({ json: { ids: [], revision: 0 } });
    } else if (Object.hasOwn(apiResponses, path)) {
      await route.fulfill({ json: apiResponses[path] });
    } else {
      throw new Error(`Unexpected fixture request: ${path}`);
    }
  });
}

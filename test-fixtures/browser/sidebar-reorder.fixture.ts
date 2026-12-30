import { expect, type Page } from "@playwright/test";
import { parseNavigationOrderSnapshot } from "../../src/client/src/api/navigationOrder";
import { serveFixture, timestamp } from "./sidebar-app.fixture";

export const detailsId = "01234567-89ab-cdef-0123-000000000001";

export async function openReorder(page: Page, query = "", theme?: string) {
  const params = new URLSearchParams(query);
  const kind = params.get("list") ?? "projects";
  const items = Array.from({ length: params.has("long") ? 24 : 3 }, (_, i) => ({
    id: params.has("details") ? `01234567-89ab-cdef-0123-${String(i + 1).padStart(12, "0")}` : String(i + 1),
    name: `Item ${String(i + 1)} — a long label to verify the preview stays within its row`,
  }));
  const fixtureProject = { id: "repo", name: "Repository", path: "/repo", createdAt: timestamp };
  const projects = kind === "projects" ? items.map((item) => ({ ...item, path: `/repo/${item.id}`, createdAt: timestamp })) : [fixtureProject];
  const projectId = projects[0]?.id ?? fixtureProject.id;
  const workspaces = kind === "workspaces" ? items.map(({ id, name }) => ({ id, projectId, label: name, path: `/repo/${id}`, effectiveConfig: {}, isMain: false }))
    : projects.map(({ id, path }) => ({ id: "root", projectId: id, label: "Root", path, effectiveConfig: {}, isMain: true }));
  const workspaceId = (params.has("last-workspace") ? workspaces.at(-1) : workspaces[0])?.id ?? "root";
  const session = (id: string, name: string) => ({ id, name, firstMessage: "", cwd: "/repo", path: `/sessions/${id}.jsonl`, created: timestamp, modified: timestamp, persisted: true, messageCount: 1 });
  const sessions = kind === "sessions" ? [...items.map(({ id, name }) => session(id, name)),
    { ...session("child", "Child of item 2"), parentSessionPath: `/sessions/${items[1]?.id ?? "2"}.jsonl` }, session("unpinned", "Unpinned session"),
    ...(params.has("archive-link") ? [
      { ...session("archived-root", "Archived parent"), archived: true, archivedAt: timestamp },
      { ...session("archived-child", "Linked archived child"), archived: true, archivedAt: timestamp, parentSessionPath: "/sessions/archived-root.jsonl", agentSubsession: true },
    ] : [])] : [];
  const prefix = "/api/machines/local";
  const orderPrefix = `${prefix}/navigation/projects`;
  const orderPath = kind === "projects" ? orderPrefix : kind === "workspaces" ? `${orderPrefix}/${projectId}/workspaces` : `${orderPrefix}/${projectId}/workspaces/${workspaceId}/session-pins`;
  let saved = { ids: items.map(({ id }) => id), revision: 0 };
  if (theme !== undefined) await page.addInitScript(() => {
    localStorage.setItem("pi-web-app-theme", JSON.stringify({ themeId: "fixture:light", auto: false }));
  });
  await page.routeWebSocket(/\/api\/machines\/local\/sessions\/[^/]+\/events(?:\?|$)/, () => undefined);
  await serveFixture(page, () => false, {
    async api(route, path) {
      if (path === orderPath) {
        if (route.request().method() === "PUT") {
          const body = parseNavigationOrderSnapshot(route.request().postDataJSON());
          expect(body.revision).toBe(saved.revision);
          saved = { ids: [...body.ids], revision: body.revision + 1 };
        }
        await route.fulfill({ json: saved });
      } else if (path === `${prefix}/projects` || path === `${prefix}/plugin-catalog/projects`) await route.fulfill({ json: projects });
      else if (path === `${prefix}/sessions`) await route.fulfill({ json: sessions });
      else if (path.startsWith(`${prefix}/sessions/`) && path.endsWith("/notifications")) {
        await route.fulfill({ json: {
          daemonInstanceId: "fixture", catalogRevision: 0,
          summary: { sessionId: path.split("/").at(-2), cwd: "/repo", inboxRevision: 0, retainedCount: 0, discardedCount: 0 },
          notifications: [], dismissThrough: { order: 0, overflowWatermark: 0 },
        } });
      } else if (path.startsWith(`${prefix}/sessions/`) && path.endsWith("/transcript-snapshot")) {
        await route.fulfill({ json: { page: { messages: [], start: 0, total: 0 }, status: null, seq: 0, partial: null } });
      } else if (path.startsWith(`${prefix}/sessions/`) && path.endsWith("/messages")) {
        await route.fulfill({ json: { messages: [], start: 0, total: 0 } });
      } else if (path.startsWith(`${prefix}/plugin-catalog/`) && path.endsWith("/sessions")) {
        await route.fulfill({ json: sessions.map((row) => ({ ...row, archived: false, archivedAt: null, pinned: false, runtime: "idle" })) });
      } else if (path.startsWith(`${prefix}/plugin-catalog/`) && path.endsWith("/workspaces")) {
        await route.fulfill({ json: workspaces.filter(({ projectId }) => projectId === path.split("/").at(-2)) });
      }
      else if (path.endsWith("/trust")) await route.fulfill({ json: { path: "/repo", trusted: false, decision: false } });
      else if (path.startsWith(`${prefix}/projects/`) && path.endsWith("/workspaces")) {
        const id = path.split("/").at(-2);
        await route.fulfill({ json: { projectId: id, ...(kind === "workspaces" ? { status: "provider", ownerPluginId: "fixture" } : { status: "folder" }), diagnostics: [], workspaces: workspaces.filter(({ projectId }) => projectId === id) } });
      } else if (path === "/api/theme" && theme !== undefined) {
        const url = "reorder-theme.css";
        await route.fulfill({ json: {
          catalog: {
            themes: [{ id: "fixture:light", pluginId: "fixture", name: "Fixture", colorScheme: "light", stylesheets: [{ id: "fixture:palette", url }] }],
            themePairs: [], defaultTheme: { themeId: "fixture:light", auto: false },
          }, stylesheets: [{ url, cssText: theme }],
        } });
      } else return false;
      return true;
    },
  });
  const location = new URLSearchParams({ project: projectId, workspace: workspaceId, view: "navigation" });
  if (params.has("archive-link")) location.set("session", "archived-child");
  await page.goto(`/primary-sidebar.html?${location}`);
  const panel = page.locator("pi-web-bundled-standard-sidebar");
  const showRows = async () => {
    const toggle = panel.locator(`#navigation-${kind} h2 button[aria-controls]`);
    await expect(toggle).toBeVisible();
    if (await toggle.getAttribute("aria-expanded") === "false") await toggle.click();
    await expect(panel.locator(`#rows-${kind} [data-reorder-id]`).first()).toBeVisible();
  };
  await showRows();
  return { showRows, saved: () => saved.ids };
}

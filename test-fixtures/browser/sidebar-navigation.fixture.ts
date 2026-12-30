import { expect, type Page, type WebSocketRoute } from "@playwright/test";
import { serveFixture, timestamp } from "./sidebar-app.fixture";

export const longName = "A long navigation label that must truncate without covering the secondary action";
const prefix = "/api/machines/local";
const repo = { id: "p1", name: longName, path: "/repo", createdAt: timestamp };
export const folderProjectPath = "/other/very-long-project-path/without-workspace-navigation";
const other = { id: "p2", name: "Second project", path: folderProjectPath, createdAt: timestamp };
const workspace = (id: string, label: string, path: string, isMain: boolean, projectId = repo.id) => ({ id, projectId, label, path, isMain, effectiveConfig: {} });
const main = workspace("w1", longName, repo.path, true);
const second = { ...workspace("w2", "Second workspace", "/repo/second", false),
  removal: { actionLabel: "Remove worktree", confirmation: "Remove the Second workspace worktree?", precondition: "fixture-precondition" },
};
const otherRoot = workspace("other-root", "Root", other.path, true, other.id);
const session = (id: string, firstMessage: string) => ({ id, firstMessage, cwd: repo.path, path: `/sessions/${id}.jsonl`, created: timestamp, modified: timestamp, messageCount: 2, persisted: true });
const parent = session("s1", longName);
const sibling = session("s2", "Second session");
const child = { ...session("agent", "Agent child"), parentSessionPath: parent.path, agentSubsession: true };
const fresh = session("fresh-conversation", "Fix a regression");
const baseStatus = { epochId: "fixture", generatedAt: timestamp, unattributed: {} };
export const sidebar = (page: Page) => page.locator("pi-web-bundled-standard-sidebar");
export const navigationRows = (page: Page, section: string) => sidebar(page).locator(`#rows-${section} .ui-nav-row`);
export async function revealSection(page: Page, section: string) {
  const toggle = sidebar(page).locator(`#navigation-${section} h2 button[aria-controls]`);
  await expect(toggle).toBeVisible();
  if (await toggle.getAttribute("aria-expanded") === "false") await toggle.click();
  await expect(navigationRows(page, section).first()).toBeVisible();
}

export async function openNavigation(page: Page, options: { workflows?: boolean; labels?: boolean; css?: string; deepForks?: boolean; activeSession?: "s1" | "s2"; folderProject?: boolean } = {}) {
  const workspaces = [main, second, otherRoot];
  let sessions: (typeof parent & { name?: string; metadata?: Record<string, unknown>; archived?: boolean; parentSessionPath?: string })[] = [parent,
    options.labels === true ? { ...sibling, metadata: { fixture: { inlineLabels: true } } } : sibling, child,
    ...(options.deepForks === true ? [
      { ...session("fork", "First manual fork"), parentSessionPath: sibling.path },
      { ...session("fork-2", "Second manual fork"), parentSessionPath: "/sessions/fork.jsonl" },
      { ...session("fork-3", "Deep manual fork"), parentSessionPath: "/sessions/fork-2.jsonl" },
      { ...session("orphan", "Detached from unavailable parent"), parentSessionPath: "/sessions/missing.jsonl" },
    ] : [])];
  let folderProjectTrusted = false;
  let realtime: WebSocketRoute | undefined;
  let statusRevision = 0;
  let catalogRevision = 0;
  const cleanups: { action: "preview" | "run"; body: unknown }[] = [];
  const renames: unknown[] = [];
  const worktreeCreates: unknown[] = [];
  const worktreeDispatches: unknown[] = [];
  if (options.css !== undefined) await page.addInitScript(() => {
    localStorage.setItem("pi-web-app-theme", JSON.stringify({ themeId: "fixture:light", auto: false }));
  });
  await page.routeWebSocket(/\/api\/machines\/local\/sessions\/[^/]+\/events(?:\?|$)/, () => undefined);
  await serveFixture(page, () => options.labels === true, {
    withWorkflows: options.workflows === true,
    realtime: (socket) => { realtime = socket; },
    async api(route, path) {
      const request = route.request();
      const requestUrl = new URL(request.url());
      let json: unknown;
      if (path === `${prefix}/projects` || path === `${prefix}/plugin-catalog/projects`) json = [repo, other];
      else if (path === `${prefix}/projects/p2/settings` || path === `${prefix}/projects/p1/settings`) {
        json = { project: path.includes("/p2/") ? other : repo, worktreeFolder: {
          path: path.includes("/p2/") ? `/mnt/worktrees/${"long-directory-name-".repeat(6)}project` : "/mnt/worktrees", source: "machine",
        } };
      } else if (path === `${prefix}/project-directories`) json = requestUrl.searchParams.get("q") === "/mnt/" ? [{ path: "/mnt/team/", kind: "other" }] : [];
      else if (path === `${prefix}/sessions`) json = requestUrl.searchParams.get("cwd") === "/repo" ? sessions : [];
      else if (path === `${prefix}/sessions/cleanup/preview` || path === `${prefix}/sessions/cleanup`) {
        expect(request.method()).toBe("POST");
        const action = path.endsWith("/preview") ? "preview" : "run";
        const body: unknown = request.postDataJSON();
        cleanups.push({ action, body });
        const totals = { archiveCount: 1, deleteCount: 0 };
        const preview = { generatedAt: timestamp, thresholds: { archiveIdleDays: 30 }, projects: [{ cwd: repo.path, ...totals }], totals };
        if (action === "preview") json = preview;
        else {
          sessions = sessions.map((row) => row.id === sibling.id ? { ...row, archived: true } : row);
          json = { ...preview, archivedSessionIds: [sibling.id], deletedSessionIds: [] };
        }
      } else if (path === `${prefix}/sessions/s2/name` && request.method() === "POST") {
        const body: unknown = request.postDataJSON();
        renames.push(body);
        if (typeof body !== "object" || body === null || !("name" in body) || typeof body.name !== "string") throw new Error("Missing rename");
        const { name } = body;
        sessions = sessions.map((row) => row.id === sibling.id ? { ...row, name } : row);
        json = { accepted: true };
      } else if (path.startsWith(`${prefix}/sessions/`) && path.endsWith("/notifications")) json = {
        daemonInstanceId: "fixture", catalogRevision: 0,
        summary: { sessionId: path.split("/").at(-2), cwd: "/repo", inboxRevision: 0, retainedCount: 0, discardedCount: 0 },
        notifications: [], dismissThrough: { order: 0, overflowWatermark: 0 },
      };
      else if (path.startsWith(`${prefix}/sessions/`) && path.endsWith("/transcript-snapshot")) json = { page: { messages: [], start: 0, total: 0 }, status: null, seq: 0, partial: null };
      else if (path.startsWith(`${prefix}/sessions/`) && path.endsWith("/messages")) json = { messages: [], start: 0, total: 0 };
      else if (path === `${prefix}/projects/p2/workspaces/${otherRoot.id}/trust`) {
        if (request.method() === "PUT") {
          expect(request.postDataJSON()).toEqual({ trusted: true });
          folderProjectTrusted = true;
        } else expect(request.method()).toBe("GET");
        json = { path: other.path, trusted: folderProjectTrusted, decision: folderProjectTrusted };
      } else if (path.endsWith("/trust")) json = { path: repo.path, trusted: false, decision: false };
      else if (path.startsWith(`${prefix}/projects/`) && path.endsWith("/workspaces")) {
        const projectId = path.split("/").at(-2);
        const resolution = projectId === repo.id ? { status: "provider", ownerPluginId: "fixture" } : { status: "folder" };
        json = { projectId, ...resolution, diagnostics: [], workspaces: workspaces.filter((row) => row.projectId === projectId) };
      } else if (path.startsWith(`${prefix}/plugin-catalog/projects/`) && path.endsWith("/workspaces")) {
        json = workspaces.filter((row) => row.projectId === path.split("/").at(-2));
      } else if (/^\/api(?:\/machines\/local)?\/paired-plugin-backends\/workflows\/projects\/p1\//u.test(path)) {
        expect(request.method()).toBe("POST");
        const body: unknown = request.postDataJSON();
        if (typeof body !== "object" || body === null || !("input" in body)) throw new Error("Missing worktree request input");
        const { input } = body;
        if (path.endsWith("/prepare")) json = { workspacePath: repo.path, branches: ["main"], defaultBase: "main", manual: { startingRefs: ["refs/heads/main"] } };
        else if (path.endsWith("/create-worktree")) {
          if (typeof input !== "object" || input === null || !("destination" in input) || typeof input.destination !== "string") throw new Error("Missing worktree destination");
          worktreeCreates.push(input);
          workspaces.push(workspace("created-worktree", "Created worktree", input.destination, false));
          json = { path: input.destination };
        } else if (path.endsWith("/dispatch")) {
          worktreeDispatches.push(input);
          sessions = [...sessions, fresh];
          json = { workspaceId: main.id, sessionId: fresh.id };
        } else return false;
      } else if (path === "/api/theme" && options.css !== undefined) {
        const url = "navigation-theme.css";
        json = {
          catalog: {
            themes: [{ id: "fixture:light", pluginId: "fixture", name: "Fixture", colorScheme: "light", stylesheets: [{ id: "fixture:navigation", url }] }],
            themePairs: [], defaultTheme: { themeId: "fixture:light", auto: false },
          }, stylesheets: [{ url, cssText: options.css }],
        };
      } else return false;
      await route.fulfill({ json });
      return true;
    },
  });
  const params = new URLSearchParams({
    project: options.folderProject === true ? other.id : repo.id,
    workspace: options.folderProject === true ? otherRoot.id : main.id,
    view: "navigation",
  });
  if (options.activeSession !== undefined) params.set("session", options.activeSession);
  await page.goto(`/primary-sidebar.html?${params}`);
  await expect(sidebar(page)).toBeVisible();
  return {
    cleanups, renames, worktreeCreates, worktreeDispatches,
    attention: (unread: boolean) => {
      if (!realtime) throw new Error("Missing fixture event connection");
      const flags = { "core:working": true, "core:intervention-required": true, "core:unread": unread };
      realtime.send(JSON.stringify({ type: "machine.status", status: {
        ...baseStatus, revision: ++statusRevision, machine: flags, projects: { p1: flags }, workspaces: { w1: flags }, sessions: { s1: flags, agent: flags },
      } }));
      for (const { id, cwd } of [parent, child]) {
        const revision = ++catalogRevision;
        realtime.send(JSON.stringify({ type: "sessions.unread", catalogId: "fixture", catalogRevision: revision, sessionId: id, cwd,
          unread: unread ? { sessionId: id, cwd, completionOrder: revision, completedAt: new Date(timestamp).toISOString() } : null }));
      }
    },
  };
}

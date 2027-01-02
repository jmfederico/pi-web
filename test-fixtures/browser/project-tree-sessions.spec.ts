import { expect, test, type WebSocketRoute } from "@playwright/test";
import { projects, serveFixture, timestamp, workspaces } from "./sidebar-app.fixture";

test("Project Tree reveals a linked agent, defers other views and keeps manual forks reachable", async ({ page, hasTouch }) => {
  await page.setViewportSize({ width: hasTouch ? 390 : 1280, height: 800 });
  await page.addInitScript(() => { localStorage.setItem("pi-web.sidebar-panel", "fixture-sidebar:tree"); });
  const prefix = "/api/machines/local";
  const catalog = prefix + "/plugin-catalog";
  const target = "/projects/alpha/workspaces/main-alpha/sessions";
  const cwd = "/fixture/alpha";
  const rows = [
    { id: "old", name: "Previous research", archived: true },
    { id: "linked", name: "Linked result", archived: true, parentSessionId: "old", agentSubsession: true },
    { id: "plan", name: "Release plan", archived: false },
    { id: "review", name: "Review changes", archived: false, parentSessionId: "plan", agentSubsession: true },
    { id: "check", name: "Check results", archived: false, parentSessionId: "review", agentSubsession: true },
    { id: "fork", name: "My follow-up", archived: false, parentSessionId: "check", agentSubsession: false },
  ].map((row) => ({ ...row, hasParent: row.parentSessionId !== undefined, cwd, created: timestamp, modified: timestamp,
    runtime: "not-hosted", pinned: false, archivedAt: row.archived ? timestamp : null }));
  const nativeReads: URLSearchParams[] = [];
  const views: (string | null)[] = [];
  const archived: string[] = [];
  let socket: WebSocketRoute | undefined;
  await serveFixture(page, () => true, {
    module: "project-tree-plugin.js",
    realtime: (connection) => { socket = connection; },
    async api(route, path) {
      const params = new URL(route.request().url()).searchParams;
      const view = params.get("archived");
      let json: unknown;
      if (path === catalog + "/projects") json = projects;
      else if (path === catalog + "/projects/alpha/workspaces") json = workspaces.filter(({ projectId }) => projectId === "alpha");
      else if (path === catalog + target) {
        views.push(view);
        json = rows.filter((row) => view === null || view === String(row.archived));
      } else if (path.startsWith(catalog + target + "/")) json = rows.find((row) => path.endsWith("/" + row.id));
      else if (path === prefix + "/sessions") {
        nativeReads.push(params);
        json = rows.filter((row) => view === null || !row.archived || params.get("includeSessionId") === row.id).map((row) => ({
          ...row, path: cwd + "/" + row.id + ".jsonl", messageCount: 1, firstMessage: "",
          parentSessionPath: row.parentSessionId === undefined ? undefined : cwd + "/" + row.parentSessionId + ".jsonl",
          archivedAt: row.archived ? timestamp : undefined,
        }));
      } else if (path === prefix + "/sessions/linked/messages") json = { messages: [], start: 0, total: 0 };
      else if (path.startsWith(prefix + "/plugin-sessions" + target + "/") && path.endsWith("/archive")) {
        const row = rows.find(({ id }) => path.endsWith("/" + id + "/archive"));
        if (row === undefined) throw new Error("Missing archived row");
        archived.push(row.id);
        row.archived = true;
        row.archivedAt = timestamp;
        json = { sessionId: row.id, archived: true, pinned: false };
      } else return false;
      await route.fulfill({ json });
      return true;
    },
  });
  await page.goto("/primary-sidebar.html?project=alpha&workspace=main-alpha&session=linked&view=navigation");
  const tree = page.getByRole("navigation", { name: "Project Tree" });
  const button = (name: string) => tree.getByRole("button", { name, exact: true });
  const groups = tree.getByRole("button", { name: /Agent subsessions/ });
  const group = groups.first();
  await expect(button("Linked result")).toHaveAttribute("aria-current", "page");
  await expect(group).toHaveAttribute("aria-expanded", "true");
  expect(nativeReads.map((params) => [params.get("archived"), params.get("includeSessionId")])).toEqual([["false", "linked"]]);
  expect(views).toEqual(["true"]);
  await button("Archived sessions").click();
  const fork = button("My follow-up");
  await expect(fork).toBeVisible();
  await expect(group).toHaveAttribute("aria-expanded", "false");
  await expect(button("Review changes")).toHaveCount(0);
  const url = page.url();
  await fork.press("ArrowLeft");
  await expect(button("Release plan")).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(group).toBeFocused();
  if (socket === undefined) throw new Error("Missing realtime connection");
  socket.send(JSON.stringify({ type: "machine.status", status: { epochId: "fixture", revision: 1, generatedAt: timestamp,
    machine: {}, projects: {}, workspaces: {}, unattributed: {}, sessions: { check: { "core:intervention-required": true } } } }));
  socket.send(JSON.stringify({ type: "sessions.unread", catalogId: "fixture", catalogRevision: 1, sessionId: "check", cwd,
    unread: { sessionId: "check", cwd, completionOrder: 1, completedAt: new Date(timestamp).toISOString() } }));
  const mark = group.getByRole("img", { name: /Unread session activity.*Needs input/ });
  await expect(mark).toBeInViewport();
  await expect(group).toBeFocused();
  if (hasTouch) await group.tap();
  else await group.press("ArrowRight");
  await expect(groups).toHaveCount(2);
  await expect(groups.nth(1)).toHaveAccessibleName(/Needs input/);
  await group.press("ArrowRight");
  await expect(button("Review changes")).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(group).toBeFocused();
  await groups.nth(1).press("Enter");
  await expect(tree.getByRole("button", { name: /^Check results/ })).toBeVisible();
  await expect(fork).toHaveCount(1);
  await fork.press("ArrowLeft");
  await expect(tree.getByRole("button", { name: /^Check results/ })).toBeFocused();
  await expect(page).toHaveURL(url);
  expect(views).toEqual(["true", "false"]);
  await button("Select sessions").click();
  await tree.getByRole("checkbox", { name: "Select Review changes" }).check();
  await group.click();
  await expect(fork).toBeVisible();
  await button("Archive").click();
  await expect(tree.getByRole("button", { name: /^Check results/ })).toBeVisible();
  expect(archived).toEqual(["review"]);
  await page.getByRole("button", { name: "Standard", exact: true }).click();
  await expect.poll(() => nativeReads.at(-1)?.has("archived")).toBe(false);
});

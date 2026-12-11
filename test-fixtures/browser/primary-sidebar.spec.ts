import { expect, test, type Page, type Route } from "@playwright/test";
import { PI_WEB_PLUGIN_LIFECYCLE_VERSION } from "../../src/shared/apiTypes";

const timestamp = "2026-01-01T00:00:00Z";
const projects = ["alpha", "beta"].map((id) => ({
  id, name: id === "alpha" ? "Alpha" : "Beta", path: `/fixture/${id}`, createdAt: timestamp,
}));
const workspaces = projects.map(({ id, path }) => ({ id: `main-${id}`, projectId: id, path, label: `${id} workspace`, isMain: true, effectiveConfig: {} }));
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

// Run the actual application startup, manifest loader, and browser routing.
// Only the gateway/daemon responses are fake; nothing reaches a live daemon.
async function serveFixture(page: Page, pluginEnabled: () => boolean, options?: { module: string; api: (route: Route, path: string) => Promise<boolean> }) {
  await page.routeWebSocket("**/api/machines/local/events", (socket) => {
    socket.send(JSON.stringify({ type: "machine.status", status: apiResponses["/api/machines/local/status"] }));
  });
  await page.route("**/pi-web-plugins/manifest.json", (route) => route.fulfill({ json: {
    lifecycleVersion: PI_WEB_PLUGIN_LIFECYCLE_VERSION, terminalMode: "recovery-disabled",
    plugins: pluginEnabled() ? [{ id: "fixture-sidebar", module: options?.module ?? "primary-sidebar-plugin.js" }] : [],
  } }));
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (await options?.api(route, path) === true) return;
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

for (const layout of ["desktop", "mobile"]) {
  test(`${layout} sidebar switches independently of navigation and opens a shareable workspace`, async ({ page, hasTouch }) => {
    await page.setViewportSize(layout === "desktop" ? { width: 1440, height: 900 } : { width: 390, height: 660 });
    let pluginEnabled = true;
    await serveFixture(page, () => pluginEnabled);
    await page.goto("/primary-sidebar.html?project=alpha&workspace=main-alpha&view=navigation");
    const initialUrl = page.url();
    const historyLength = await page.evaluate(() => history.length);
    const picker = page.getByRole("group", { name: "Sidebar panel" });
    const standardPanel = picker.getByRole("button", { name: "Standard" });
    const fixturePanel = picker.getByRole("button", { name: "Fixture panel" });
    const alpha = page.locator('project-list [data-project-id="alpha"]');
    const beta = page.locator('project-list [data-project-id="beta"]');
    const currentProject = page.getByText(/^Current project:/);
    const open = page.getByRole("button", { name: "Open Beta workspace" });
    const projectsSection = page.getByRole("heading", { name: /Projects/ }).getByRole("button");
    // On mobile, Standard initially expands Sessions for a selected workspace.
    if (layout === "mobile") await projectsSection.click();
    await expect(alpha).toHaveAttribute("aria-current", "true");
    await expect(standardPanel).toHaveAttribute("aria-pressed", "true");
    await expect(picker).toBeInViewport({ ratio: 1 });

    await fixturePanel.focus();
    await fixturePanel.press("Enter");
    await expect(fixturePanel).toHaveAttribute("aria-pressed", "true");
    await expect(fixturePanel).toBeFocused();
    await expect(currentProject).toHaveText("Current project: Alpha");
    await expect(alpha).toHaveCount(0);
    await standardPanel.click();
    await expect(alpha).toHaveAttribute("aria-current", "true");
    await fixturePanel.click();
    await expect(currentProject).toHaveText("Current project: Alpha");
    await expect(page).toHaveURL(initialUrl);
    expect(await page.evaluate(() => history.length)).toBe(historyLength);

    // Drive the real hit target below the fold. The host picker must stay
    // visible below the plugin body even after it scrolls to the last control.
    await expect(open).not.toBeInViewport();
    if (hasTouch) await open.tap();
    else await open.click();
    await expect(picker).toBeInViewport({ ratio: 1 });
    await expect(open).toBeInViewport({ ratio: 1 });
    const openBounds = await open.boundingBox();
    const switcherBounds = await picker.boundingBox();
    expect(openBounds).not.toBeNull();
    expect(switcherBounds).not.toBeNull();
    if (openBounds !== null && switcherBounds !== null) expect(openBounds.y + openBounds.height).toBeLessThanOrEqual(switcherBounds.y);
    await expect(currentProject).toHaveText("Current project: Beta");
    const destination = new URL(initialUrl);
    destination.searchParams.set("project", "beta");
    destination.searchParams.set("workspace", "main-beta");
    await expect(page).toHaveURL(destination.href);
    await page.goBack();
    await expect(page).toHaveURL(initialUrl);
    await expect(currentProject).toHaveText("Current project: Alpha");
    await page.goForward();
    await expect(page).toHaveURL(destination.href);
    await expect(currentProject).toHaveText("Current project: Beta");

    // Reopen the exact link with the same browser preference but no plugin.
    pluginEnabled = false;
    await page.reload();
    if (layout === "mobile") {
      await expect(projectsSection).toContainText("Beta");
      await projectsSection.click();
    }
    await expect(beta).toHaveAttribute("aria-current", "true");
    await expect(page.getByRole("button", { name: "Start a new session" })).toBeEnabled();
    await expect(picker).toHaveCount(0);
    await expect(open).toHaveCount(0);
    await expect(page).toHaveURL(destination.href);
  });
}

test("Project Tree reveals the linked session and manages only checked rows in one workspace", async ({ page, hasTouch }) => {
  await page.setViewportSize(hasTouch ? { width: 390, height: 660 } : { width: 1280, height: 820 });
  const prefix = "/api/machines/local";
  const target = "/projects/alpha/workspaces/main-alpha/sessions";
  const cwd = "/fixture/alpha";
  const rows = [
    { id: "linked", name: "Linked conversation", archived: true, runtime: "not-hosted" },
    { id: "review", name: "Review changes", archived: false, runtime: "idle" },
    { id: "running", name: "Running checks", archived: false, runtime: "busy" },
  ].map((row) => ({ ...row, cwd, pinned: false, created: timestamp, modified: timestamp, archivedAt: row.archived ? timestamp : null }));
  const writes: string[] = [];
  await serveFixture(page, () => true, {
    module: "project-tree-plugin.js",
    async api(route, path) {
      const catalog = `${prefix}/plugin-catalog`;
      let json: unknown;
      if (path === `${catalog}/projects`) json = projects;
      else if (path.startsWith(`${catalog}/projects/`) && path.endsWith("/workspaces")) {
        json = workspaces.filter(({ projectId }) => path === `${catalog}/projects/${projectId}/workspaces`);
      } else if (path === `${catalog}${target}`) json = rows;
      else if (path.startsWith(`${catalog}${target}/`)) json = rows.find((row) => path.endsWith(`/${row.id}`));
      else if (path === `${prefix}/sessions`) json = rows.map((row) => ({
        ...row, path: `${cwd}/${row.id}.jsonl`, messageCount: 0, firstMessage: "",
        archivedAt: row.archived ? timestamp : undefined,
      }));
      else if (path === `${prefix}/sessions/linked/messages`) json = { messages: [], start: 0, total: 0 };
      else if (path === `${prefix}/plugin-sessions${target}/review/archive` || path === `${prefix}/plugin-sessions${target}/review/restore`) {
        expect(route.request().method()).toBe("POST");
        writes.push(path);
        const row = rows.find(({ id }) => id === "review");
        if (row === undefined) throw new Error("Missing fixture session");
        row.archived = path.endsWith("/archive");
        row.archivedAt = row.archived ? timestamp : null;
        json = { sessionId: row.id, archived: row.archived, pinned: false };
      } else return false;
      await route.fulfill({ json });
      return true;
    },
  });

  await page.goto("/primary-sidebar.html?project=alpha&workspace=main-alpha&session=linked&view=navigation");
  const picker = page.getByRole("group", { name: "Sidebar panel" });
  await expect(picker.getByRole("button", { name: "Standard" })).toHaveAttribute("aria-pressed", "true");
  await picker.getByRole("button", { name: "Project Tree" }).click();
  const tree = page.getByRole("navigation", { name: "Project Tree" });
  const controls = tree.getByRole("group", { name: "Session controls for alpha workspace" });
  const archived = controls.getByRole("button", { name: "Archived sessions" });
  const select = controls.getByRole("button", { name: "Select sessions" });
  await expect(tree.getByRole("button", { name: "Linked conversation" })).toHaveAttribute("aria-current", "page");
  await expect(tree.getByRole("button", { name: "Beta", exact: true })).toHaveAttribute("aria-expanded", "false");

  await expect(archived).toHaveAttribute("aria-pressed", "true");
  await archived.click();
  await select.click();
  await expect(select).toHaveAttribute("aria-pressed", "true");
  await expect(archived).toBeDisabled();
  await expect(tree.getByRole("checkbox", { name: "Select Running checks" })).toBeDisabled();
  await tree.getByRole("checkbox", { name: "Select Review changes" }).check();
  await expect(tree.getByText("1 selected")).toBeVisible();
  await expect(page).toHaveURL(/session=linked/);
  await tree.getByRole("button", { name: "Archive", exact: true }).click();
  await expect(tree.getByRole("button", { name: "Review changes" })).toHaveCount(0);
  await expect(tree.getByText("Archived: 1")).toBeVisible();

  await tree.getByRole("button", { name: "Done" }).click();
  await expect(select).toBeDisabled();
  await expect(archived).toBeFocused();
  await archived.click();
  await select.click();
  await tree.getByRole("checkbox", { name: "Select Review changes" }).check();
  await tree.getByRole("button", { name: "Restore", exact: true }).click();
  await expect(tree.getByText("Restored: 1")).toBeVisible();
  await expect(tree.getByRole("button", { name: "Review changes" })).toHaveCount(0);
  expect(writes).toEqual([`${prefix}/plugin-sessions${target}/review/archive`, `${prefix}/plugin-sessions${target}/review/restore`]);

  await tree.getByRole("button", { name: "Done" }).click();
  await expect(select).toBeFocused();
  await tree.getByRole("button", { name: "Linked conversation" }).click();
  await expect(page).toHaveURL(/(?:\?|&)view=chat(?:&|$)/);
});

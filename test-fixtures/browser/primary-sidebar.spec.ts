import { expect, test, type Page } from "@playwright/test";
import { PI_WEB_PLUGIN_LIFECYCLE_VERSION } from "../../src/shared/apiTypes";

const timestamp = "2026-01-01T00:00:00Z";
const projects = ["alpha", "beta"].map((id) => ({
  id, name: id === "alpha" ? "Alpha" : "Beta", path: `/fixture/${id}`, createdAt: timestamp,
}));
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
  ...Object.fromEntries(projects.map(({ id, path }) => [`/api/machines/local/projects/${id}/workspaces`, {
    projectId: id, status: "folder", diagnostics: [],
    workspaces: [{ id: `main-${id}`, projectId: id, path, label: `${id} workspace`, isMain: true, effectiveConfig: {} }],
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
async function serveFixture(page: Page, pluginEnabled: () => boolean) {
  await page.routeWebSocket("**/api/machines/local/events", (socket) => {
    socket.send(JSON.stringify({ type: "machine.status", status: apiResponses["/api/machines/local/status"] }));
  });
  await page.route("**/pi-web-plugins/manifest.json", (route) => route.fulfill({ json: {
    lifecycleVersion: PI_WEB_PLUGIN_LIFECYCLE_VERSION, terminalMode: "recovery-disabled",
    plugins: pluginEnabled() ? [{ id: "fixture-sidebar", module: "primary-sidebar-plugin.js" }] : [],
  } }));
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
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
    const picker = page.getByRole("combobox", { name: "Sidebar panel" });
    const alpha = page.locator('project-list [data-project-id="alpha"]');
    const beta = page.locator('project-list [data-project-id="beta"]');
    const currentProject = page.getByText(/^Current project:/);
    const open = page.getByRole("button", { name: "Open Beta workspace" });
    const projectsSection = page.getByRole("heading", { name: /Projects/ }).getByRole("button");
    // On mobile, Standard initially expands Sessions for a selected workspace.
    if (layout === "mobile") await projectsSection.click();
    await expect(alpha).toHaveAttribute("aria-current", "true");
    await expect(picker).toHaveValue("core:sidebar.standard");
    await expect(picker).toBeInViewport({ ratio: 1 });

    await picker.selectOption({ label: "Fixture panel" });
    await expect(currentProject).toHaveText("Current project: Alpha");
    await expect(alpha).toHaveCount(0);
    await picker.selectOption({ label: "Standard" });
    await expect(alpha).toHaveAttribute("aria-current", "true");
    await picker.selectOption({ label: "Fixture panel" });
    await expect(currentProject).toHaveText("Current project: Alpha");
    await expect(page).toHaveURL(initialUrl);
    expect(await page.evaluate(() => history.length)).toBe(historyLength);

    // Drive the real hit target below the fold. The host picker must stay
    // visible even when the plugin body has scrolled to its last control.
    await expect(open).not.toBeInViewport();
    if (hasTouch) await open.tap();
    else await open.click();
    await expect(picker).toBeInViewport({ ratio: 1 });
    await expect(open).toBeInViewport({ ratio: 1 });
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

import { expect, test, type WebSocketRoute } from "@playwright/test";
import { projects, serveFixture, timestamp, workspaces } from "./sidebar-app.fixture";

test("bundled Standard switches panels and archives a selected branch with its hidden agents", async ({ page, hasTouch }) => {
  await page.setViewportSize({ width: hasTouch ? 390 : 1280, height: 800 });
  const parentPath = "/fixture/sessions/parent.jsonl";
  const sessions = [
    { id: "parent", name: "Parent conversation", path: parentPath },
    { id: "child", name: "Child conversation", path: "/fixture/sessions/child.jsonl", parentSessionPath: parentPath, agentSubsession: true },
    { id: "transient", name: "Unsaved conversation", path: "/fixture/sessions/unsaved.jsonl", persisted: false },
  ].map((row) => ({ cwd: "/fixture/alpha", created: timestamp, modified: timestamp, persisted: true, archived: false, messageCount: 1, firstMessage: "Hello", ...row }));
  const archiveRequests: unknown[] = [];
  await serveFixture(page, () => true, {
    module: "project-tree-plugin.js",
    async api(route, path) {
      const catalog = "/api/machines/local/plugin-catalog";
      if (path === `${catalog}/projects`) await route.fulfill({ json: projects });
      else if (path === `${catalog}/projects/alpha/workspaces`) await route.fulfill({ json: workspaces.filter(({ projectId }) => projectId === "alpha") });
      else if (path === `${catalog}/projects/alpha/workspaces/main-alpha/sessions`) await route.fulfill({ json: sessions.map((session) => ({
        ...session, archivedAt: session.archived ? timestamp : null, pinned: false, runtime: "idle",
      })) });
      else if (path === "/api/machines/local/sessions") await route.fulfill({ json: sessions });
      else if (path === "/api/machines/local/sessions/bulk/archive" && route.request().method() === "POST") {
        archiveRequests.push(route.request().postDataJSON());
        for (const row of sessions) if (row.id !== "transient") row.archived = true;
        await route.fulfill({ json: { archived: true, archivedSessionIds: ["parent", "child"], failures: [], generatedAt: timestamp } });
      } else if (path === "/api/machines/local/sessions/parent/restore" && route.request().method() === "POST") {
        const parent = sessions.find((row) => row.id === "parent");
        if (parent === undefined) throw new Error("Missing parent fixture");
        parent.archived = false;
        await route.fulfill({ json: { restored: true } });
      } else if (path === "/api/machines/local/sessions/parent/transcript-snapshot") await route.fulfill({ json: {
        page: { messages: [], start: 0, total: 0 }, status: null, seq: 0, partial: null,
      } });
      else if (path === "/api/machines/local/sessions/parent/messages") await route.fulfill({ json: { messages: [], start: 0, total: 0 } });
      else if (path === "/api/machines/local/sessions/parent/notifications") await route.fulfill({ json: {
        daemonInstanceId: "fixture", catalogRevision: 0,
        summary: { sessionId: "parent", cwd: "/fixture/alpha", inboxRevision: 0, retainedCount: 0, discardedCount: 0 },
        notifications: [], dismissThrough: { order: 0, overflowWatermark: 0 },
      } });
      else return false;
      return true;
    },
  });
  await page.routeWebSocket("**/api/machines/local/sessions/parent/events", () => undefined);
  await page.goto("/primary-sidebar.html?project=alpha&workspace=main-alpha&view=navigation");
  const panel = page.locator("pi-web-bundled-standard-sidebar");
  await expect(panel.getByText("Alpha", { exact: true })).toBeVisible();
  // An ordinary folder opens its only workspace without showing a workspace selector.
  await expect(panel.locator("#navigation-workspaces")).toHaveCount(0);
  await expect(panel.getByRole("button", { name: /^Projects/ })).toHaveAttribute("aria-expanded", String(!hasTouch));
  await expect(panel.getByRole("button", { name: /^Sessions/ })).toHaveAttribute("aria-expanded", "true");
  if (!hasTouch) {
    const badge = panel.getByRole("button", { name: /^Sessions/ }).locator("kbd");
    await page.keyboard.press("w");
    await expect(badge).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(badge).toHaveCount(0);
    await panel.getByRole("button", { name: /^Projects/ }).click();
  }
  const disclosure = panel.getByRole("button", { name: /Agent subsessions/ });
  const child = panel.getByText(/Child conversation/);
  await expect(child).toHaveCount(0);
  if (hasTouch) await disclosure.tap();
  else await disclosure.press("Enter");
  await expect(child).toBeInViewport();
  const parentRow = panel.locator(".ui-nav-row").filter({ hasText: "Parent conversation" });
  await expect(parentRow).toHaveAttribute("data-expanded", "true");
  const childTrigger = panel.getByRole("button", { name: "Actions for Child conversation" });
  await childTrigger.click();
  const childMenu = page.getByRole("group", { name: "Actions for Child conversation" });
  await expect(childMenu).toBeVisible();
  expect(await childTrigger.evaluate((trigger: HTMLButtonElement) =>
    trigger.ariaControlsElements?.[0]?.matches(".ui-nav-row-menu:popover-open"))).toBe(true);
  // A plugin-local rerender removes the anchor; no pointer light dismissal.
  await disclosure.evaluate((button: HTMLButtonElement) => { button.click(); });
  await expect(childTrigger).toHaveCount(0);
  await expect(childMenu).toHaveCount(0);
  await expect(parentRow).toHaveAttribute("data-expanded", "false");
  const actions = panel.getByRole("button", { name: "Actions for Parent conversation" });
  if (hasTouch) await actions.tap();
  else await actions.press("Enter");
  const menu = page.getByRole("group", { name: "Actions for Parent conversation" });
  await expect(menu.getByRole("button", { name: "Copy session ID" })).toBeVisible();
  await page.getByRole("group", { name: "Sidebar panel" }).getByRole("button", { name: "Project Tree (beta)" }).click();
  await expect(menu).toHaveCount(0);
  await expect(panel).toHaveCount(0);
  await expect(page.getByRole("navigation", { name: "Project Tree" })).toBeVisible();
  const picker = page.getByRole("group", { name: "Sidebar panel" });
  if (hasTouch) {
    await page.locator("app-context-bar").getByRole("button", { name: /^Session:/ }).tap();
    await expect(picker.getByRole("button", { name: "Project Tree (beta)" })).toHaveAttribute("aria-pressed", "true");
  }
  const standardButton = picker.getByRole("button", { name: "Standard", exact: true });
  await expect(standardButton.locator("svg")).toBeVisible();
  await standardButton.click();
  await expect(panel.getByRole("button", { name: /^Projects/ })).toHaveAttribute("aria-expanded", "false");
  await expect(child).toHaveCount(0);
  await panel.getByRole("button", { name: "Select current sessions" }).click();
  await expect(parentRow).toHaveAttribute("data-selecting", "true");
  await panel.getByRole("checkbox", { name: "Select Parent conversation" }).check();
  await expect(parentRow).toHaveAttribute("data-selected", "true");
  await expect(panel.getByRole("button", { name: "Clear selected (2)" })).toBeVisible();
  await panel.getByRole("checkbox", { name: "Select Unsaved conversation" }).check();
  await expect(panel.getByRole("button", { name: "Clear selected (3)" })).toBeVisible();
  await panel.getByRole("button", { name: "Archive", exact: true }).click();
  const archived = panel.getByRole("button", { name: "Archived (2)" });
  await expect(archived).toHaveAttribute("aria-expanded", "false");
  expect(archiveRequests).toEqual([{ sessions: [{ id: "parent", cwd: "/fixture/alpha" }, { id: "child", cwd: "/fixture/alpha" }] }]);
  await archived.click();
  await actions.click();
  const restored = page.waitForResponse((response) => response.url().endsWith("/sessions/parent/restore") && response.ok());
  await menu.getByRole("button", { name: "Restore", exact: true }).click();
  await restored;
  await expect(page).toHaveURL((url) => url.searchParams.get("session") === "parent");
});

test("retains a legacy Standard preference when falling back to Project Tree", async ({ page, hasTouch }) => {
  await page.setViewportSize({ width: hasTouch ? 390 : 1280, height: 800 });
  await page.addInitScript(() => { localStorage.setItem("pi-web.sidebar-panel", "core:sidebar.standard"); });
  await serveFixture(page, () => true, {
    module: "project-tree-plugin.js", includeStandard: false,
    async api(route, path) {
      if (path === "/api/machines/local/plugin-catalog/projects") {
        await route.fulfill({ json: projects });
        return true;
      }
      return false;
    },
  });
  await page.goto("/primary-sidebar.html?view=navigation");
  await expect(page.getByRole("navigation", { name: "Project Tree" })).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem("pi-web.sidebar-panel"))).toBe("core:sidebar.standard");
});

test("bundled Standard persists project drag order without selecting the dragged row", async ({ page, context, hasTouch }) => {
  await page.setViewportSize({ width: hasTouch ? 390 : 1280, height: 800 });
  await serveFixture(page, () => true, {
    module: "project-tree-plugin.js",
    async api(route, path) {
      if (path === "/api/machines/local/plugin-catalog/projects") {
        await route.fulfill({ json: projects });
        return true;
      }
      if (path === "/api/machines/local/navigation/projects" && route.request().method() === "PUT") {
        const body: unknown = route.request().postDataJSON();
        expect(body).toEqual({ ids: ["beta", "alpha"], revision: 0 });
        await route.fulfill({ json: { ids: ["beta", "alpha"], revision: 1 } });
        return true;
      }
      return false;
    },
  });
  await page.goto("/primary-sidebar.html?project=alpha&workspace=main-alpha&view=navigation");
  const panel = page.locator("pi-web-bundled-standard-sidebar");
  const heading = panel.getByRole("button", { name: /^Projects/ });
  await expect(heading).toBeVisible();
  if (await heading.getAttribute("aria-expanded") === "false") await heading.click();
  const alpha = panel.locator('[data-reorder-id="alpha"]');
  const beta = panel.locator('[data-reorder-id="beta"]');
  await expect(alpha).toBeInViewport();
  await expect(beta).toBeInViewport();
  const from = await beta.boundingBox();
  const to = await alpha.boundingBox();
  if (from === null || to === null) throw new Error("Project rows are not positioned");
  const x = from.x + 36;
  const y = from.y + from.height / 2;
  const targetY = to.y + to.height / 4;
  const preview = panel.locator(".list-drag-preview");
  if (hasTouch) {
    const client = await context.newCDPSession(page);
    const touch = (type: "touchStart" | "touchMove" | "touchEnd", touchY: number) => client.send("Input.dispatchTouchEvent", {
      type, touchPoints: type === "touchEnd" ? [] : [{ x, y: touchY, id: 1 }],
    });
    await touch("touchStart", y);
    await touch("touchMove", y + 2);
    await expect(preview).toBeVisible();
    await touch("touchMove", targetY);
    await touch("touchEnd", targetY);
  } else {
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, targetY, { steps: 6 });
    await expect(preview).toBeVisible();
    await page.mouse.up();
  }
  await expect(panel.locator("#rows-projects [data-reorder-id]").first()).toHaveAttribute("data-reorder-id", "beta");
  await expect(alpha).toHaveAttribute("aria-current", "true");
  await expect(preview).toHaveCount(0);
  await alpha.press("ArrowRight");
  await expect(panel.getByRole("button", { name: /^Sessions/ })).toBeFocused();
  await expect(heading).toHaveAttribute("aria-expanded", String(!hasTouch));
});

test("mobile navigation has one Actions button and opens machines from the context bar", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 660 });
  await serveFixture(page, () => false);
  await page.route("**/api/machines", (route) => route.fulfill({ json: { machines: [
    { id: "local", name: "Local", kind: "local", createdAt: timestamp, updatedAt: timestamp },
    { id: "remote", name: "Remote", kind: "remote", baseUrl: "https://remote.invalid", createdAt: timestamp, updatedAt: timestamp },
  ] } }));
  await page.route("**/api/machines/remote/**", (route) => route.fulfill({ json: { machineId: "remote", ok: false, checkedAt: timestamp } }));
  await page.routeWebSocket("**/api/machines/remote/events", () => {
    // The offline machine emits no events.
  });
  await page.goto("/primary-sidebar.html?project=alpha&workspace=main-alpha&view=navigation");
  const remote = page.locator('[data-machine-id="remote"]');
  await expect(page.getByRole("button", { name: "Show Actions", exact: true })).toBeVisible();
  await expect(remote).toHaveCount(0);
  const machine = page.getByRole("button", { name: /^Machine: Local/ });
  await machine.click();
  await expect(remote).toBeInViewport({ ratio: 1 });
  await page.getByRole("button", { name: /Machines 2/ }).press("Enter");
  await expect(remote).toHaveCount(0);
  await expect(machine).toBeFocused();
  await machine.press("Enter");
  const projectsToggle = page.getByRole("button", { name: /Projects Alpha/ });
  await expect(projectsToggle).toBeInViewport({ ratio: 1 });
  await projectsToggle.click();
  await expect(remote).toHaveCount(0);
});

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
    const standard = page.locator("pi-web-bundled-standard-sidebar");
    const alpha = standard.locator('#rows-projects [data-reorder-id="alpha"]');
    const beta = standard.locator('#rows-projects [data-reorder-id="beta"]');
    const currentProject = page.getByText(/^Current project:/);
    const open = page.getByRole("button", { name: "Open Beta workspace" });
    const projectsSection = standard.getByRole("button", { name: /^Projects/ });
    // On mobile, Standard initially expands Sessions for a selected workspace.
    if (layout === "mobile") await projectsSection.click();
    await expect(alpha).toHaveAttribute("aria-current", "true");
    await expect(standardPanel).toHaveAttribute("aria-pressed", "true");
    await expect(picker).toBeInViewport({ ratio: 1 });
    await page.keyboard.press("w");
    await page.keyboard.press("b");
    await expect(alpha).toBeFocused();

    await fixturePanel.focus();
    await fixturePanel.press("Enter");
    await expect(fixturePanel).toHaveAttribute("aria-pressed", "true");
    await expect(fixturePanel).toBeFocused();
    await expect(currentProject).toHaveText("Current project: Alpha");
    await expect(alpha).toHaveCount(0);
    await page.keyboard.press("w");
    await page.keyboard.press("b");
    await expect(page.getByRole("region", { name: "Fixture panel" })).toBeFocused();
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
    expect(await page.evaluate(() => localStorage.getItem("pi-web.sidebar-panel"))).toBe("fixture-sidebar:custom");
    await expect(open).toHaveCount(0);
    await expect(page).toHaveURL(destination.href);
  });
}

test("Project Tree actions copy from a background row and return focus without navigating", async ({ page, hasTouch }) => {
  await page.setViewportSize({ width: hasTouch ? 360 : 1280, height: 800 });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", { value: {
      writeText: (value: string) => { sessionStorage.setItem("fixture-clipboard", value); return Promise.resolve(); },
    } });
  });
  const session = {
    id: "background-session", name: "Background session", cwd: "/fixture/beta", created: timestamp, modified: timestamp,
    archived: false, runtime: "idle", pinned: false, path: "/fixture/sessions/background.jsonl", messageCount: 1, firstMessage: "Hello",
  };
  await serveFixture(page, () => true, {
    module: "project-tree-plugin.js",
    async api(route, path) {
      const catalog = "/api/machines/local/plugin-catalog";
      let json: unknown;
      if (path === `${catalog}/projects`) json = projects;
      else if (path.startsWith(`${catalog}/projects/`) && path.endsWith("/workspaces")) {
        json = workspaces.filter(({ projectId }) => path === `${catalog}/projects/${projectId}/workspaces`);
      } else if (path === `${catalog}/projects/beta/workspaces/main-beta/sessions`) json = [{ ...session, archivedAt: null }];
      else if (path.endsWith("/sessions") && path.startsWith(catalog)) json = [];
      else if (path === "/api/machines/local/sessions/background-session/name") {
        expect(route.request().method()).toBe("POST");
        expect(route.request().postDataJSON()).toEqual({ cwd: session.cwd, name: "Renamed in Project Tree" });
        json = { accepted: true };
      } else if (path === "/api/machines/local/projects/beta/workspaces/main-beta/trust") json = { path: session.cwd, decision: null, trusted: false };
      else if (path === "/api/machines/local/sessions" && new URL(route.request().url()).searchParams.get("cwd") === session.cwd) {
        json = [{ ...session, persisted: true }, { ...session, id: "grandchild", path: "/fixture/sessions/grandchild.jsonl",
          parentSessionPath: "/fixture/sessions/archived.jsonl", archiveTreeParentPath: session.path }];
      }
      else return false;
      await route.fulfill({ json });
      return true;
    },
  });
  await page.goto("/primary-sidebar.html?project=alpha&workspace=main-alpha&view=navigation");
  const initialUrl = page.url();
  await page.getByRole("button", { name: "Project Tree" }).click();
  const tree = page.getByRole("navigation", { name: "Project Tree" });
  await tree.getByRole("button", { name: "Beta", exact: true }).click();
  const workspaceActions = tree.getByRole("button", { name: "Actions for beta workspace" });
  if (hasTouch) await workspaceActions.tap();
  else await workspaceActions.press("Enter");
  const workspaceMenu = page.getByRole("group", { name: "Actions for beta workspace", exact: true });
  await expect(workspaceMenu).toBeVisible();
  await expect(workspaceActions).toHaveAttribute("aria-expanded", "true");
  const anchor = await workspaceActions.boundingBox();
  const menu = await workspaceMenu.boundingBox();
  if (anchor === null || menu === null) throw new Error("Missing row-action geometry");
  expect(Math.abs(menu.x + menu.width - (anchor.x + anchor.width))).toBeLessThanOrEqual(2);
  expect(Math.min(Math.abs(menu.y - (anchor.y + anchor.height)), Math.abs(menu.y + menu.height - anchor.y))).toBeLessThanOrEqual(2);
  if (!hasTouch) {
    await page.keyboard.press("Tab");
    await expect(workspaceMenu.getByRole("checkbox", { name: "Trusted" })).toBeFocused();
  }
  await workspaceMenu.getByRole("button", { name: "Copy path" }).click();
  expect(await page.evaluate(() => sessionStorage.getItem("fixture-clipboard"))).toBe("/fixture/beta");
  await page.keyboard.press("Escape");
  await expect(workspaceMenu).not.toBeVisible();
  await expect(workspaceActions).toHaveAttribute("aria-expanded", "false");
  if (!hasTouch) await expect(workspaceActions).toBeFocused();
  await workspaceActions.click();
  await expect(workspaceMenu).toBeVisible();
  await workspaceActions.click();
  await expect(workspaceMenu).not.toBeVisible();
  await workspaceActions.click();
  await expect(workspaceMenu).toBeVisible();
  await page.getByRole("button", { name: "Project Tree (beta)", exact: true }).click();
  await expect(workspaceMenu).not.toBeVisible();
  await tree.getByRole("button", { name: "Show sessions for beta workspace" }).click();
  await tree.getByRole("button", { name: "Actions for Background session" }).click();
  const sessionMenu = page.getByRole("group", { name: "Actions for Background session", exact: true });
  await expect(sessionMenu).toBeVisible();
  await expect(sessionMenu.getByRole("button", { name: "Archive with descendants (1)" })).toBeVisible();
  await sessionMenu.getByRole("button", { name: "Copy session ID" }).click();
  expect(await page.evaluate(() => sessionStorage.getItem("fixture-clipboard"))).toBe(session.id);
  await sessionMenu.getByRole("button", { name: "Rename session…" }).click();
  await expect(sessionMenu).not.toBeVisible();
  const renameDialog = page.getByRole("dialog", { name: "Rename session", exact: true });
  await expect(renameDialog).toBeVisible();
  const nameInput = page.getByRole("textbox", { name: "Session name" });
  await expect(nameInput).toHaveValue(session.name);
  await nameInput.fill("Renamed in Project Tree");
  await page.getByRole("button", { name: "Rename", exact: true }).click();
  await expect(renameDialog).not.toBeVisible();
  await expect(page).toHaveURL(initialUrl);
});

test("Project Tree toggles the active workspace from its row and starts work in a collapsed empty workspace", async ({ page, hasTouch }) => {
  await page.setViewportSize(hasTouch ? { width: 360, height: 660 } : { width: 1280, height: 820 });
  const prefix = "/api/machines/local";
  const cwd = "/fixture/alpha";
  const created = {
    id: "started", name: "Started from the tree", cwd, path: `${cwd}/started.jsonl`,
    created: timestamp, modified: timestamp, messageCount: 0, firstMessage: "", pinned: false,
  };
  let started = false;
  await serveFixture(page, () => true, {
    module: "project-tree-plugin.js",
    async api(route, path) {
      const catalog = `${prefix}/plugin-catalog`;
      let json: unknown;
      if (path === `${catalog}/projects`) json = projects;
      else if (path.startsWith(`${catalog}/projects/`) && path.endsWith("/workspaces")) {
        json = workspaces.filter(({ projectId }) => path === `${catalog}/projects/${projectId}/workspaces`);
      } else if (path === `${catalog}/projects/alpha/workspaces/main-alpha/sessions` && started) {
        json = [{ ...created, archived: false, runtime: "idle", archivedAt: null }];
      } else if (path === `${catalog}/projects/beta/workspaces/main-beta/sessions`) {
        json = [{ ...created, id: "beta-session", name: "Beta conversation", cwd: "/fixture/beta", archived: false, runtime: "idle", archivedAt: null }];
      } else if (path.startsWith(`${catalog}/projects/`) && path.endsWith("/sessions")) json = [];
      else if (path === `${prefix}/sessions` && route.request().method() === "POST") {
        expect(route.request().postDataJSON()).toMatchObject({ cwd, startupToken: expect.stringMatching(/^creating:/) });
        started = true;
        json = created;
      } else if (path === `${prefix}/sessions` && started && new URL(route.request().url()).searchParams.get("cwd") === cwd) json = [created];
      else if (path === `${prefix}/sessions/started/messages`) json = { messages: [], start: 0, total: 0 };
      else if (path === `${prefix}/sessions/started/notifications`) json = {
        daemonInstanceId: "fixture", catalogRevision: 0,
        summary: { sessionId: created.id, cwd, inboxRevision: 0, retainedCount: 0, discardedCount: 0 },
        notifications: [], dismissThrough: { order: 0, overflowWatermark: 0 },
      };
      else return false;
      await route.fulfill({ json });
      return true;
    },
  });
  await page.routeWebSocket("**/api/machines/local/sessions/started/events", () => undefined);

  await page.goto("/primary-sidebar.html?project=alpha&workspace=main-alpha&view=navigation");
  await page.getByRole("button", { name: "Project Tree" }).click();
  const tree = page.getByRole("navigation", { name: "Project Tree" });
  await tree.getByRole("button", { name: "Hide sessions for alpha workspace" }).click();
  await tree.getByRole("button", { name: "Beta", exact: true }).click();
  const beta = tree.getByRole("button", { name: "beta workspace", exact: true });
  if (hasTouch) await beta.tap();
  else await beta.click();
  await expect(beta).toHaveAttribute("aria-current", "true");
  await expect(page).toHaveURL(/workspace=main-beta/);
  const session = tree.getByRole("button", { name: "Beta conversation", exact: true });
  await expect(session).toBeVisible();
  const workspaceUrl = page.url();
  if (hasTouch) await beta.tap();
  else await beta.click();
  await expect(session).not.toBeVisible();
  await expect(beta).toHaveAttribute("aria-current", "true");
  await expect(page).toHaveURL(workspaceUrl);
  await beta.press("Enter");
  await expect(session).toBeVisible();
  await expect(page).toHaveURL(workspaceUrl);
  const start = tree.getByRole("button", { name: "Start a session in alpha workspace" });
  if (hasTouch) await start.tap();
  else await start.press("Enter");
  await expect(page).toHaveURL((url) => url.searchParams.get("workspace") === "main-alpha"
    && url.searchParams.get("session") === created.id && url.searchParams.get("view") === "chat");
  expect(started).toBe(true);
});

test("Project Tree updates a background workspace and preserves keyboard focus when a row moves", async ({ page, hasTouch }) => {
  await page.setViewportSize(hasTouch ? { width: 390, height: 660 } : { width: 1280, height: 820 });
  const created = (id: string, name: string) => ({
    id, name, cwd: "/fixture/beta", created: timestamp, modified: timestamp, pinned: false,
    archived: false, archivedAt: null, runtime: "idle", path: `/fixture/beta/${id}.jsonl`, messageCount: 0, firstMessage: "",
  });
  const first = created("first", "First session");
  // Its global cleanup protection belongs to a different workspace pin scope.
  const second = { ...created("second", "Second session"), pinned: true, metadata: { fixture: { workflow: "Open workflow workspace" } } };
  const third = { ...created("third", "New session"), created: "2026-03-01T10:00:00.000Z" };
  let rows = [first, second];
  let pins = { ids: ["retained"], revision: 1 };
  const pinWrites: string[] = [];
  let socket: WebSocketRoute | undefined;
  const send = (event: unknown) => {
    if (socket === undefined) throw new Error("Missing realtime connection");
    socket.send(JSON.stringify(event));
  };
  await serveFixture(page, () => true, {
    module: "project-tree-plugin.js",
    withFixturePlugin: true,
    realtime: (connection) => { socket = connection; },
    async api(route, path) {
      const catalog = "/api/machines/local/plugin-catalog";
      let json: unknown;
      if (path === `${catalog}/projects`) json = projects;
      else if (path.startsWith(`${catalog}/projects/`) && path.endsWith("/workspaces")) {
        json = workspaces.filter(({ projectId }) => path === `${catalog}/projects/${projectId}/workspaces`);
      } else if (path === `${catalog}/projects/beta/workspaces/main-beta/sessions`) {
        json = rows.map((row) => row.id === third.id ? { ...row, modified: null } : row);
      }
      else if (path === `${catalog}/projects/alpha/workspaces/main-alpha/sessions`) json = [];
      else if (path === "/api/machines/local/navigation/projects/beta/workspaces/main-beta/session-pins") json = pins;
      else if (/^\/api\/machines\/local\/plugin-sessions\/projects\/beta\/workspaces\/main-beta\/sessions\/second\/(?:pin|unpin)$/.test(path)) {
        expect(route.request().method()).toBe("POST");
        const pinning = path.endsWith("/pin");
        pinWrites.push(pinning ? "pin" : "unpin");
        if (pinWrites.length === 1) {
          await route.fulfill({ status: 500, json: { error: "Pin store unavailable" } });
          return true;
        }
        pins = { ids: pinning ? ["retained", second.id] : ["retained"], revision: pins.revision + 1 };
        await route.fulfill({ json: { ok: true } });
        return true;
      } else if (path === "/api/machines/local/projects/beta/workspaces") json = {
        projectId: "beta", status: "folder", diagnostics: [], workspaces: workspaces.filter(({ projectId }) => projectId === "beta")
          .map((workspace) => ({ ...workspace, effectiveConfig: { uploads: { defaultFolder: "beta-uploads" } } })),
      };
      else return false;
      await route.fulfill({ json });
      return true;
    },
  });

  await page.goto("/primary-sidebar.html?project=alpha&workspace=main-alpha&view=navigation");
  await page.getByRole("button", { name: "Project Tree" }).click();
  const tree = page.getByRole("navigation", { name: "Project Tree" });
  await tree.getByRole("button", { name: "Beta", exact: true }).press("Enter");
  await tree.getByRole("button", { name: "Show sessions for beta workspace" }).press("Enter");
  const secondSession = tree.getByRole("button", { name: "Second session", exact: true });
  await secondSession.focus();
  await expect(secondSession).toBeFocused();

  rows = [{ ...second, name: "Renamed session" }, first];
  send({ type: "session.name", sessionId: second.id, name: "Renamed session" });
  const renamed = tree.getByRole("button", { name: /^Renamed session/ });
  await expect(renamed).toBeFocused();
  expect(await renamed.evaluate((button) => button.closest("li")?.previousElementSibling === null)).toBe(true);

  // A hosted-only session has no file mtime, so the catalog can return it last.
  rows = [...rows, third];
  send({ type: "session.created", session: { ...third, modified: third.created, archivedAt: undefined } });
  const rowOrder = tree.getByRole("button", { name: /^(First session|Renamed session|New session)(\s|$)/ });
  await expect(rowOrder).toHaveText(["New session", "Renamed session", "First session"]);
  await expect(renamed).toBeFocused();

  rows = rows.map((row) => row.id === second.id ? { ...row, runtime: "busy" } : row);
  send({ type: "activity.update", activity: { sessionId: second.id, phase: "active", label: "Working", at: timestamp } });
  const activeIcon = renamed.getByRole("img", { name: "Session active" });
  await expect(activeIcon).toBeVisible();
  const animationEndTimes = (icon: Element) => icon.getAnimations({ subtree: true })
    .map((animation) => animation.effect?.getComputedTiming().endTime);
  expect(await activeIcon.evaluate(animationEndTimes)).toEqual([Infinity]);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(activeIcon).toBeVisible();
  expect(await activeIcon.evaluate(animationEndTimes)).toEqual([]);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  rows = rows.map((row) => row.id === second.id ? { ...row, runtime: "idle" } : row);
  send({ type: "activity.update", activity: { sessionId: second.id, phase: "idle", label: "Idle", at: timestamp } });
  await expect(renamed.getByRole("img", { name: "Session active" })).toHaveCount(0);

  // Host snapshots, not the catalog's idle/busy value, own current attention.
  const baseStatus = { epochId: "fixture", generatedAt: timestamp, machine: {}, projects: {}, workspaces: {}, unattributed: {} };
  send({ type: "machine.status", status: { ...baseStatus, revision: 1, sessions: { [second.id]: { "core:intervention-required": true } } } });
  const needsInput = renamed.getByRole("img", { name: "Needs input", exact: true });
  await expect(needsInput).toBeVisible();
  await expect(needsInput.locator(".navigation-cue-ring")).toBeVisible();
  await expect(needsInput.locator(".navigation-cue-center")).toHaveCount(0);
  const unreadEvent = { type: "sessions.unread", catalogId: "fixture", sessionId: second.id, cwd: second.cwd };
  send({ ...unreadEvent, catalogRevision: 1, unread: { sessionId: second.id, cwd: second.cwd, completionOrder: 1, completedAt: new Date(timestamp).toISOString() } });
  const combined = renamed.getByRole("img", { name: /Unread session activity.*Needs input/ });
  await expect(combined).toBeVisible();
  expect(await combined.evaluate(animationEndTimes)).toEqual([]);
  const combinedMark = combined.locator(".navigation-cue");
  await expect(combinedMark).toHaveCount(1);
  await expect(combinedMark.locator(".navigation-cue-ring")).toBeVisible();
  await expect(combinedMark.locator(".navigation-cue-center")).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(combined).toBeInViewport({ ratio: 1 });
  await expect(tree.getByRole("img", { name: /Unread session activity/ })).toHaveCount(1);
  send({ type: "machine.status", status: { ...baseStatus, revision: 2,
    sessions: { [second.id]: { "core:intervention-required": true, "core:working": true } } } });
  await expect(renamed.getByRole("img", { name: /Unread session activity.*Needs input.*Session active/ }).locator(".navigation-cue"))
    .not.toHaveCSS("animation-name", "none");
  send({ type: "machine.status", status: { ...baseStatus, revision: 3, sessions: {} } });
  const unreadIcon = renamed.getByRole("img", { name: "Unread session activity", exact: true });
  await expect(unreadIcon).toBeVisible();
  await expect(unreadIcon.locator(".navigation-cue-center")).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  expect(await unreadIcon.evaluate(animationEndTimes)).toEqual([]);
  send({ ...unreadEvent, catalogRevision: 2, unread: null });
  await expect(renamed.getByRole("img")).toHaveCount(0);
  await expect(renamed).toBeFocused();
  await expect(tree.getByRole("button", { name: "Hide sessions for beta workspace" })).toHaveAttribute("aria-expanded", "true");
  await expect(page).toHaveURL(/workspace=main-alpha/);

  // Read and write the row’s pin scope without navigating or relying on global protection.
  const pin = tree.getByRole("button", { name: "Pin Renamed session", exact: true });
  const togglePin = async () => {
    await expect(pin).toBeEnabled();
    if (hasTouch) await pin.tap();
    else await pin.press("Enter");
  };
  await expect(pin).toHaveAttribute("aria-pressed", "false");
  await expect(pin.locator("svg")).toHaveCSS("fill", "none");
  await expect(pin).toBeInViewport({ ratio: 1 });
  if (!hasTouch) {
    const row = tree.locator(".session-line").filter({ has: page.getByRole("button", { name: "Pin Renamed session", exact: true }) });
    const idleBackground = await row.evaluate((element) => getComputedStyle(element).backgroundColor);
    await renamed.hover();
    const hoverBackground = await row.evaluate((element) => getComputedStyle(element).backgroundColor);
    expect(hoverBackground).not.toBe(idleBackground);
    await pin.hover();
    await expect(row).toHaveCSS("background-color", hoverBackground);
  }
  await togglePin();
  await expect(tree.getByRole("alert")).toContainText("Pin store unavailable");
  await expect(pin).toHaveAttribute("aria-pressed", "false");
  if (!hasTouch) await expect(pin).toBeFocused();
  await togglePin();
  await expect(pin).toHaveAttribute("aria-pressed", "true");
  await expect(pin.locator("svg")).not.toHaveCSS("fill", "none");
  await expect(rowOrder).toHaveText(["Renamed session", "New session", "First session"]);
  if (!hasTouch) await expect(pin).toBeFocused();
  await togglePin();
  await expect(pin).toHaveAttribute("aria-pressed", "false");
  await expect(rowOrder).toHaveText(["New session", "Renamed session", "First session"]);
  expect(pinWrites).toEqual(["pin", "pin", "unpin"]);
  pins = { ids: ["retained", first.id, second.id], revision: pins.revision + 1 };
  send({ type: "session-pins.changed", projectId: "beta", workspaceId: "main-beta", revision: pins.revision });
  await expect(pin).toHaveAttribute("aria-pressed", "true");
  await expect(rowOrder).toHaveText(["First session", "Renamed session", "New session"]);
  if (!hasTouch) await expect(pin).toBeFocused();
  await expect(tree.getByRole("button", { name: "Hide sessions for beta workspace" })).toHaveAttribute("aria-expanded", "true");
  await expect(page).toHaveURL((url) => url.searchParams.get("workspace") === "main-alpha" && !url.searchParams.has("session"));

  // A contributed control from the background row gets that row's resolved
  // workspace and metadata, not Alpha's selection. It owns its own hit target.
  const workflow = tree.getByRole("button", { name: "Open workflow workspace" });
  await expect(workflow).toBeVisible();
  await expect(renamed.getByRole("button")).toHaveCount(0);
  if (hasTouch) await workflow.tap();
  else await workflow.press("Enter");
  await expect(page).toHaveURL((url) => url.searchParams.get("workspace") === "main-beta" && !url.searchParams.has("session"));
});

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
  const linked = tree.getByRole("button", { name: "Linked conversation", exact: true });
  await expect(linked).toHaveAttribute("aria-current", "page");
  const alpha = tree.getByRole("button", { name: "Alpha", exact: true });
  const beta = tree.getByRole("button", { name: "Beta", exact: true });
  const workspace = tree.getByRole("button", { name: "alpha workspace", exact: true });
  const disclosure = tree.getByRole("button", { name: /sessions for alpha workspace/ });
  await expect(beta).toHaveAttribute("aria-expanded", "false");

  const initialUrl = page.url();
  await page.keyboard.press("w");
  await page.keyboard.press("b");
  await expect(linked).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(workspace).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(linked).not.toBeVisible();
  await expect(page).toHaveURL(initialUrl);
  await page.keyboard.press("Enter");
  await expect(linked).toHaveAttribute("aria-current", "page");
  await page.keyboard.press("ArrowLeft");
  await expect(disclosure).toHaveAttribute("aria-expanded", "false");
  await page.keyboard.press("ArrowLeft");
  await expect(alpha).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(workspace).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(disclosure).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("ArrowDown");
  await expect(linked).toBeFocused();
  await page.keyboard.press("End");
  await expect(beta).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(beta).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("Home");
  await expect(alpha).toBeFocused();
  await expect(page).toHaveURL(initialUrl);

  const leftOffset = (button: Element) => {
    const list = button.closest("ul");
    if (list === null) throw new Error("Missing session list");
    return button.getBoundingClientRect().left - list.getBoundingClientRect().left;
  };
  const selectedOffset = await linked.evaluate(leftOffset);
  await expect(archived).toHaveAttribute("aria-pressed", "true");
  await archived.click();
  const review = tree.getByRole("button", { name: "Review changes", exact: true });
  expect(await review.evaluate(leftOffset)).toBeCloseTo(selectedOffset);
  await page.keyboard.press("w");
  await page.keyboard.press("b");
  await expect(alpha).toBeFocused();
  await select.click();
  await expect(select).toHaveAttribute("aria-pressed", "true");
  await expect(archived).toBeDisabled();
  await expect(tree.getByRole("checkbox", { name: "Select Running checks" })).toBeDisabled();
  await tree.getByRole("checkbox", { name: "Select Review changes" }).check();
  await expect(tree.getByText("1 selected")).toBeVisible();
  await expect(page).toHaveURL(/session=linked/);
  await tree.getByRole("button", { name: "Archive", exact: true }).click();
  await expect(tree.getByRole("button", { name: "Review changes", exact: true })).toHaveCount(0);
  await expect(tree.getByText("Archived: 1")).toBeVisible();

  await tree.getByRole("button", { name: "Done" }).click();
  await expect(select).toBeDisabled();
  await expect(archived).toBeFocused();
  await archived.click();
  await select.click();
  await tree.getByRole("checkbox", { name: "Select Review changes" }).check();
  await tree.getByRole("button", { name: "Restore", exact: true }).click();
  await expect(tree.getByText("Restored: 1")).toBeVisible();
  await expect(tree.getByRole("button", { name: "Review changes", exact: true })).toHaveCount(0);
  expect(writes).toEqual([`${prefix}/plugin-sessions${target}/review/archive`, `${prefix}/plugin-sessions${target}/review/restore`]);

  await tree.getByRole("button", { name: "Done" }).click();
  await expect(select).toBeFocused();
  // The accent strip is outside the native button but still part of the row.
  const linkedRow = tree.locator(".session-line").filter({ has: page.getByRole("button", { name: "Linked conversation", exact: true }) });
  await linkedRow.scrollIntoViewIfNeeded();
  const bounds = await linkedRow.boundingBox();
  if (bounds === null) throw new Error("Missing session row bounds");
  const x = bounds.x + selectedOffset / 2;
  const y = bounds.y + bounds.height / 2;
  if (hasTouch) await page.touchscreen.tap(x, y);
  else await page.mouse.click(x, y);
  await expect(page).toHaveURL(/(?:\?|&)view=chat(?:&|$)/);

  await page.keyboard.press("ControlOrMeta+k");
  const search = page.locator("action-palette input");
  await search.fill("Focus Sidebar");
  await search.press("Enter");
  await expect(linked).toBeFocused();
  await expect(picker.getByRole("button", { name: "Project Tree" })).toHaveAttribute("aria-pressed", "true");
});

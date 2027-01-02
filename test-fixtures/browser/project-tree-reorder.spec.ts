import { expect, test, type Locator, type Page } from "@playwright/test";
import { parseNavigationOrderSnapshot } from "../../src/client/src/api/navigationOrder";
import { projects, serveFixture, timestamp, workspaces } from "./sidebar-app.fixture";

const prefix = "/api/machines/local";
const projectOrder = `${prefix}/navigation/projects`;
const workspaceOrder = `${projectOrder}/alpha/workspaces`;
const pinOrder = `${workspaceOrder}/main-alpha/session-pins`;

async function openTree(page: Page, { extraProjects = 0, longWorktree = false } = {}) {
  const catalogProjects = [...projects, ...Array.from({ length: extraProjects }, (_, index) => {
    const id = `project-${String(index)}`;
    return { id, name: id, path: `/fixture/${id}`, createdAt: timestamp };
  })];
  const alpha = workspaces.find(({ id }) => id === "main-alpha");
  if (alpha === undefined) throw new Error("Missing fixture workspace");
  const extra = { ...alpha, id: "alpha-extra", label: "Extra workspace", path: "/fixture/alpha-extra", isMain: false };
  const last = { ...alpha, id: "alpha-last", label: "Last workspace", path: "/fixture/alpha-last", isMain: false };
  const projectWorkspaces = [...workspaces, extra, ...(longWorktree ? [last] : [])];
  const sessionLabels = ["First pin", "Second pin", "Unpinned", ...Array.from({ length: longWorktree ? 30 : 0 }, (_, index) => `Session ${String(index + 1)}`)];
  const sessions = sessionLabels.map((name, index) => ({
    id: `session-${String(index)}`, name, cwd: alpha.path, created: timestamp, modified: timestamp,
    archived: false, archivedAt: null, runtime: "idle", pinned: index < 2,
  }));
  const children = ["Agent task", "Manual fork"].map((name, index) => ({
    ...sessions[0], id: `child-${String(index)}`, name, pinned: false, hasParent: true, parentSessionId: "session-0", agentSubsession: index === 0,
  }));
  const saved = new Map([
    [projectOrder, { ids: catalogProjects.map(({ id }) => id), revision: 1 }],
    [workspaceOrder, { ids: longWorktree ? [extra.id, alpha.id, last.id] : [alpha.id, extra.id], revision: 1 }],
    [pinOrder, { ids: ["session-0", "session-1"], revision: 1 }],
  ]);
  let visibleProjects = catalogProjects;
  await serveFixture(page, () => true, {
    module: "project-tree-plugin.js",
    async api(route, path) {
      let json: unknown;
      const order = saved.get(path);
      if (order !== undefined) {
        if (route.request().method() === "PUT") {
          const next = parseNavigationOrderSnapshot(route.request().postDataJSON());
          expect(next.revision).toBe(order.revision);
          saved.set(path, { ids: [...next.ids], revision: order.revision + 1 });
        }
        json = saved.get(path);
      } else if (path === `${prefix}/projects`) json = catalogProjects;
      else if (path === `${prefix}/plugin-catalog/projects`) json = visibleProjects;
      else if (path.startsWith(`${prefix}/plugin-catalog/projects/`) && path.endsWith("/workspaces")) {
        json = projectWorkspaces.filter(({ projectId }) => path === `${prefix}/plugin-catalog/projects/${projectId}/workspaces`);
      } else if (path === `${prefix}/projects/alpha/workspaces`) {
        json = { projectId: "alpha", status: "folder", diagnostics: [], workspaces: projectWorkspaces.filter(({ projectId }) => projectId === "alpha") };
      } else if (path === `${prefix}/plugin-catalog/projects/alpha/workspaces/main-alpha/sessions`) json = [...sessions, ...children];
      else if (path.startsWith(`${prefix}/plugin-catalog/projects/`) && path.endsWith("/sessions")) json = [];
      else return false;
      await route.fulfill({ json });
      return true;
    },
  });
  await page.goto("/primary-sidebar.html?project=alpha&workspace=main-alpha&view=navigation");
  await page.getByRole("button", { name: "Project Tree (beta)", exact: true }).click();
  const tree = page.getByRole("navigation", { name: "Project Tree" });
  return {
    tree, row: (name: string) => tree.getByRole("button", { name, exact: true }), saved,
    closeProject: (id: string) => { visibleProjects = visibleProjects.filter((project) => project.id !== id); },
  };
}

test("Project Tree identifies the main workspace without changing the row name", async ({ page }) => {
  const { row } = await openTree(page, { longWorktree: true });
  const main = row("alpha workspace");
  const linked = row("Extra workspace");
  await expect(main).toHaveAccessibleDescription("Main workspace");
  await expect(main).toHaveAttribute("aria-current", "true");
  await expect(linked).not.toHaveAccessibleDescription(/Main workspace/);

  const house = main.locator('svg[data-icon="mainWorkspace"] path');
  const folder = linked.locator('svg[data-icon="workspace"] path');
  await expect(house).toBeVisible();
  await expect(folder).toBeVisible();
  expect(await house.getAttribute("d")).not.toBe(await folder.getAttribute("d"));

  await linked.click();
  await expect(linked).toHaveAttribute("aria-current", "true");
  await expect(main).not.toHaveAttribute("aria-current");
  await expect(main).toHaveAccessibleDescription("Main workspace");
});

async function point(row: Locator, edge: "middle" | "top" | "bottom" = "middle") {
  await expect(row).toBeVisible();
  const box = await row.boundingBox();
  if (box === null) throw new Error("Missing Project Tree row geometry");
  return { x: box.x + 30, y: box.y + (edge === "top" ? 4 : edge === "bottom" ? box.height - 4 : box.height / 2) };
}

async function drag(page: Page, from: Locator, to: Locator, preview = false) {
  const start = await point(from);
  const end = await point(to, "top");
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 8 });
  if (preview) await expect(page.locator(".list-drag-preview")).toBeVisible();
  await page.mouse.up();
}

test("Project Tree reorders sibling lists without navigating and shares the saved order with Standard", async ({ page, hasTouch }) => {
  await page.setViewportSize({ width: hasTouch ? 390 : 1280, height: 820 });
  const { tree, row, saved } = await openTree(page);
  const url = page.url();
  await expect(row("Unpinned")).toBeVisible();
  await expect(row("Alpha")).toHaveAttribute("aria-expanded", "true");
  await drag(page, row("Beta"), row("Alpha"), true);
  await expect.poll(() => saved.get(projectOrder)?.ids).toEqual(["beta", "alpha"]);
  await expect(row("Beta")).toHaveAttribute("aria-expanded", "false");
  await expect(row("First pin")).toBeVisible();

  await drag(page, row("Extra workspace"), row("alpha workspace"));
  await expect.poll(() => saved.get(workspaceOrder)?.ids).toEqual(["alpha-extra", "main-alpha"]);
  // Releasing over another list must not reorder the source branch.
  await drag(page, row("Extra workspace"), row("Beta"), true);
  await expect(page.locator(".list-drag-preview")).toHaveCount(0);
  await tree.getByRole("button", { name: /Agent subsessions/ }).click();
  await expect(row("Agent task")).toBeVisible();
  await expect(row("Pin Manual fork")).toHaveCount(0);
  // Below the first root's own midpoint, but above its entire group's midpoint.
  await drag(page, row("Second pin"), tree.getByRole("button", { name: /Agent subsessions/ }));
  await expect.poll(() => saved.get(pinOrder)?.ids).toEqual(["session-1", "session-0"]);
  expect(saved.get(workspaceOrder)?.revision).toBe(2);
  await expect(page).toHaveURL(url);
  await expect(tree.locator(".tree-row.session .row-name")).toHaveText(["Second pin", "First pin", "Agent task", "Manual fork", "Unpinned"]);

  await page.getByRole("button", { name: "Standard", exact: true }).click();
  const standard = page.locator("pi-web-bundled-standard-sidebar");
  const projectToggle = standard.getByRole("button", { name: /^Projects/ });
  if (await projectToggle.getAttribute("aria-expanded") === "false") await projectToggle.click();
  await expect(standard.locator("#rows-projects .ui-nav-row-label")).toHaveText(["Beta", "Alpha"]);
});

test("Project Tree opens a row on the first click after a cancelled drag and catalog change", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 660 });
  const { tree, row, closeProject } = await openTree(page);
  const beta = row("Beta");
  const start = await point(beta);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(800, start.y - 20, { steps: 8 });
  await expect(page.locator(".list-drag-preview")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(page.locator(".list-drag-preview")).toHaveCount(0);

  closeProject("alpha");
  await tree.getByRole("button", { name: "Refresh tree" }).click();
  await expect(row("Alpha")).toHaveCount(0);
  await expect(beta).toHaveAttribute("aria-expanded", "false");
  await beta.click();
  await expect(beta).toHaveAttribute("aria-expanded", "true");
});

test("Project Tree shows where a worktree will land beside an expanded worktree", async ({ page, hasTouch }) => {
  await page.setViewportSize({ width: hasTouch ? 320 : 1280, height: 660 });
  const { tree, row, saved } = await openTree(page, { longWorktree: true });
  const target = row("alpha workspace");
  await expect(row("First pin")).toBeInViewport();
  await expect(row("Last workspace")).not.toBeInViewport();
  const start = await point(row("Extra workspace"));
  const end = await point(target, "bottom");
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 8 });
  const marker = tree.locator(".tree-row.workspace.drop-after");
  await expect(marker).toContainText("alpha workspace");
  await expect(marker).toBeInViewport();
  expect(await marker.evaluate((element) => {
    const line = getComputedStyle(element, "::after");
    const top = Number.parseFloat(line.top);
    return line.content !== "none" && top >= 0 && top < element.getBoundingClientRect().height;
  })).toBe(true);
  await page.mouse.up();
  await expect.poll(() => saved.get(workspaceOrder)?.ids).toEqual(["main-alpha", "alpha-extra", "alpha-last"]);
  await expect(row("First pin")).toBeVisible();
});

test("Project Tree scrolls its shared viewport to reach off-screen siblings while dragging", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 660 });
  const { tree, row, saved } = await openTree(page, { extraProjects: 24 });
  const start = await point(row("Beta"));
  const last = row("project-23");
  await expect(last).not.toBeInViewport();
  const box = await tree.boundingBox();
  if (box === null) throw new Error("Missing Project Tree viewport");
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x, box.y + box.height - 4, { steps: 8 });
  await expect(last).toBeInViewport({ ratio: 0.8 });
  await page.mouse.up();
  await expect.poll(() => saved.get(projectOrder)?.ids.at(-1)).toBe("beta");
  await expect(row("Beta")).toHaveAttribute("aria-expanded", "false");
});

test("Project Tree can reorder pinned sessions with a touch hold and drag", async ({ page, context, browserName, isMobile }) => {
  test.skip(browserName !== "chromium" || !isMobile, "Native touch injection uses Chromium CDP in the touch profile.");
  await page.setViewportSize({ width: 390, height: 660 });
  const { tree, row, saved } = await openTree(page);
  await tree.getByRole("button", { name: /Agent subsessions/ }).tap();
  await expect(row("Agent task")).toBeVisible();
  const start = await point(row("Second pin"));
  const end = await point(tree.getByRole("button", { name: /Agent subsessions/ }), "top");
  const client = await context.newCDPSession(page);
  await client.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ ...start, id: 1 }] });
  await expect(page.locator(".list-drag-preview")).toBeVisible();
  await client.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ ...end, id: 1 }] });
  await client.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await expect.poll(() => saved.get(pinOrder)?.ids).toEqual(["session-1", "session-0"]);
  await expect(page.locator(".list-drag-preview")).toHaveCount(0);
  await expect(tree.locator(".tree-row.session .row-name")).toHaveText(["Second pin", "First pin", "Agent task", "Manual fork", "Unpinned"]);
  await expect(page).toHaveURL(/view=navigation/);
});

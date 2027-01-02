import { expect, test, type WebSocketRoute } from "@playwright/test";
import { CORE_STATUS_FLAGS, type StatusFlags } from "../../src/shared/machineStatus";
import { projects, serveFixture, timestamp, workspaces } from "./sidebar-app.fixture";

const catalog = "/api/machines/local/plugin-catalog/projects";

test("Project Tree shows live rollups without loading or selecting the affected branches", async ({ page, hasTouch }) => {
  await page.setViewportSize({ width: hasTouch ? 390 : 1280, height: 800 });
  await page.addInitScript(() => { localStorage.setItem("pi-web.sidebar-panel", "fixture-sidebar:tree"); });
  let socket: WebSocketRoute | undefined;
  const catalogReads: string[] = [];
  await serveFixture(page, () => true, {
    module: "project-tree-plugin.js",
    realtime: (connection) => { socket = connection; },
    async api(route, path) {
      if (path === catalog) await route.fulfill({ json: projects });
      else if (path.startsWith(`${catalog}/`) && path.endsWith("/workspaces")) {
        await route.fulfill({ json: workspaces.filter(({ projectId }) => path === `${catalog}/${projectId}/workspaces`) });
      } else if (path.startsWith(`${catalog}/`) && path.endsWith("/sessions")) await route.fulfill({ json: [] });
      else return false;
      catalogReads.push(path);
      return true;
    },
  });
  await page.goto("/primary-sidebar.html?project=alpha&workspace=main-alpha&view=navigation");
  const url = page.url();
  const tree = page.getByRole("navigation", { name: "Project Tree" });
  const project = tree.getByRole("button", { name: "Beta", exact: true });
  const workspace = tree.getByRole("button", { name: "beta workspace", exact: true });
  await expect(project).toHaveAttribute("aria-expanded", "false");
  await project.focus();
  const { interventionRequired, unread, working, terminal } = CORE_STATUS_FLAGS;
  function update(revision: number, projectFlags: StatusFlags, workspaceFlags: StatusFlags) {
    if (socket === undefined) throw new Error("Missing realtime connection");
    socket.send(JSON.stringify({ type: "machine.status", status: {
      epochId: "fixture", revision, generatedAt: timestamp, machine: projectFlags,
      projects: { beta: projectFlags }, workspaces: { "main-beta": workspaceFlags }, unattributed: {},
    } }));
  }
  update(1, { [interventionRequired]: true, [unread]: true, [working]: true, [terminal]: true }, { [terminal]: true });
  await expect(project).toHaveAccessibleDescription(/Needs input.*Unread session activity.*Session active/);
  await expect(project).toBeFocused();
  expect(catalogReads).not.toContain(`${catalog}/beta/workspaces`);

  const mark = project.locator(".corner-cue .navigation-cue");
  await expect(mark).toHaveCount(1);
  await expect(mark).toBeInViewport();
  const ring = mark.locator(".navigation-cue-ring");
  const center = mark.locator(".navigation-cue-center");
  await expect(ring).toHaveCSS("border-style", "solid");
  await expect(center).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(mark).not.toHaveCSS("animation-name", "none");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(mark).toHaveCSS("animation-name", "none");
  const ringBox = await ring.boundingBox();
  const centerBox = await center.boundingBox();
  if (ringBox === null || centerBox === null) throw new Error("Missing ring or center geometry");
  expect(centerBox.x).toBeGreaterThan(ringBox.x);
  expect(centerBox.x + centerBox.width).toBeLessThan(ringBox.x + ringBox.width);
  const markerBox = await mark.boundingBox();
  const labelBox = await project.locator(".row-name").boundingBox();
  expect(markerBox).not.toBeNull();
  expect(labelBox).not.toBeNull();
  if (markerBox === null || labelBox === null) throw new Error("Missing icon or label geometry");
  expect(markerBox.x + markerBox.width).toBeLessThanOrEqual(labelBox.x);
  await project.click();
  await expect(workspace).toHaveAccessibleDescription("Main workspace · Terminal active");
  await expect(workspace.locator(".corner-cue .navigation-cue-center")).toHaveCSS("border-radius", "1px");
  await expect(project).toHaveAccessibleDescription(/Needs input.*Unread session activity.*Session active/);
  expect(catalogReads.some((path) => path.startsWith(`${catalog}/beta/`) && path.endsWith("/sessions"))).toBe(false);
  await expect(page).toHaveURL(url);

  update(2, { [unread]: true, [working]: true }, { [unread]: true });
  await expect(workspace).toHaveAccessibleDescription("Main workspace · Unread session activity");
  await expect(ring).toHaveCount(0);
  await expect(center).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await expect(mark).not.toHaveCSS("animation-name", "none");
  update(3, { [working]: true }, {});
  await expect(center).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(workspace).toHaveAccessibleDescription("Main workspace");

  await page.getByRole("button", { name: "Standard", exact: true }).click();
  const standard = page.locator("pi-web-bundled-standard-sidebar");
  const projectsToggle = standard.getByRole("button", { name: /^Projects/ });
  if (await projectsToggle.getAttribute("aria-expanded") === "false") await projectsToggle.click();
  const standardRow = standard.locator(".ui-nav-row").filter({ hasText: "Beta" });
  const standardMark = standardRow.getByRole("img");
  const standardRing = standardMark.locator(".navigation-cue-ring");
  const standardCenter = standardMark.locator(".navigation-cue-center");
  update(4, { [interventionRequired]: true, [unread]: true, [terminal]: true }, { [terminal]: true });
  await expect(standardRow.getByRole("img", { name: /Needs input.*Unread session activity.*Terminal active/ })).toHaveCount(1);
  await expect(standardRing).toBeVisible();
  await expect(standardCenter).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(standardMark.locator(".navigation-cue")).not.toHaveCSS("animation-name", "none");
  update(5, { [interventionRequired]: true, [terminal]: true }, { [terminal]: true });
  await expect(standardRing).toBeVisible();
  await expect(standardCenter).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  update(6, { [terminal]: true }, { [terminal]: true });
  await expect(standardRow.getByRole("img", { name: "Terminal active", exact: true })).toHaveCount(1);
  await expect(standardRing).toHaveCount(0);
  update(7, {}, {});
  await expect(standardMark).toHaveCount(0);
});

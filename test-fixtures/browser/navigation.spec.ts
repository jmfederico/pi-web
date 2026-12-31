import { expect, test } from "@playwright/test";
import { serveFixture } from "./sidebar-app.fixture";
import { longName, navigationRows, openNavigation, revealSection, sidebar } from "./sidebar-navigation.fixture";

const sections = [
  { section: "projects", query: "project", nextId: "p2" },
  { section: "workspaces", query: "workspace", nextId: "w2" },
  { section: "sessions", query: "session", nextId: "s2" },
] as const;

for (const { section, query, nextId } of sections) {
  test(`${section} rows keep separate hit targets and activate by keyboard`, async ({ page, hasTouch }) => {
    await openNavigation(page, section === "sessions" ? { activeSession: "s1" } : {});
    await revealSection(page, section);
    const rows = navigationRows(page, section);
    const first = rows.filter({ hasText: longName });
    const next = rows.filter({ hasText: /Second (?:project|workspace|session)/ });
    await expect(first).toHaveAttribute("aria-current", "true");
    const geometry = await first.evaluate((element) => {
      const main = element.querySelector(".ui-nav-row-main");
      const actions = element.querySelector(".ui-nav-row-action");
      const label = element.querySelector(".ui-nav-row-label");
      const list = element.closest(".ui-nav-list");
      if (!main || !actions || !label || !list) throw new Error("Missing row anatomy");
      return {
        fullWidth: Math.abs(element.getBoundingClientRect().width - list.clientWidth) <= 1,
        separated: main.getBoundingClientRect().right <= actions.getBoundingClientRect().left + 1,
        labelTruncated: label.scrollWidth > label.clientWidth,
        noHorizontalScroll: list.scrollWidth <= list.clientWidth,
      };
    });
    expect(geometry).toEqual({ fullWidth: true, separated: true, labelTruncated: true, noHorizontalScroll: true });
    await first.focus();
    await first.press("ArrowDown");
    await expect(next).toBeFocused();
    await expect(first).toHaveAttribute("aria-current", "true");
    await next.press("Enter");
    await expect(page).toHaveURL((url) => url.searchParams.get(query) === nextId);
    if (hasTouch && section !== "sessions") {
      await expect(page.getByRole("navigation", { name: "Current location" }).getByRole("button", { name: /Second (project|workspace)/i })).toBeVisible();
    } else {
      await expect(next).toHaveAttribute("aria-current", "true");
      await expect(first).not.toHaveAttribute("aria-current");
    }
  });
}

test("mobile Standard gives all remaining height to the one open section", async ({ page, hasTouch }) => {
  test.skip(!hasTouch, "Only the compact sidebar is an accordion");
  await openNavigation(page, { activeSession: "s1" });
  const panel = sidebar(page);
  for (const { section } of sections) {
    const heading = panel.locator(`#navigation-${section} .ui-nav-section-toggle`).first();
    if (await heading.getAttribute("aria-expanded") === "false") await heading.tap();
    await expect(panel.locator("section[data-collapsed=false]")).toHaveCount(1);
    await expect(panel.locator("section[data-collapsed=false]")).toHaveAttribute("data-ui-context", section);
    const unusedHeight = await panel.locator(".navigation-sections").evaluate((container) =>
      container.getBoundingClientRect().height - [...container.children].reduce((sum, child) => sum + child.getBoundingClientRect().height, 0));
    expect(Math.abs(unusedHeight)).toBeLessThanOrEqual(1);
    await expect(panel.locator(`#rows-${section}`)).toBeVisible();
  }
});

test("Standard headings align their titles and keep collapsed summaries in one line", async ({ page, hasTouch }) => {
  await openNavigation(page, { activeSession: "s1" });
  const panel = sidebar(page);
  await expect(panel.locator("section > h2")).toHaveCount(3);
  const projectHeading = panel.locator("#navigation-projects .ui-nav-section-toggle").first();
  if (!hasTouch) await projectHeading.click();
  const positions = await panel.locator("section > h2 .section-title").evaluateAll((titles) =>
    titles.map((title) => title.getBoundingClientRect().left - (title.closest("h2")?.getBoundingClientRect().left ?? 0)));
  expect(Math.max(...positions) - Math.min(...positions)).toBeLessThanOrEqual(1);
  const summary = projectHeading.locator(".section-selected");
  await expect(summary).toHaveAttribute("title", longName);
  await expect(summary).toHaveCSS("white-space", "nowrap");
  await expect(summary).toHaveCSS("font-size", "12px");
  await expect(panel.getByRole("button", { name: "Start a new session" })).toBeVisible();
});

test("project settings opens from the row menu and returns keyboard focus to its trigger", async ({ page }) => {
  await openNavigation(page);
  await revealSection(page, "projects");
  const trigger = navigationRows(page, "projects").nth(1).getByRole("button", { name: /Actions for/ });
  await trigger.click();
  const trust = page.getByRole("checkbox", { name: "Trust root folder" });
  await expect(trust).toBeEnabled();
  await expect(trust).toHaveAccessibleDescription(/\/other/u);
  await page.getByRole("button", { name: "Project settings…" }).click();
  const panel = page.locator("project-settings-dialog");
  await expect(panel.getByRole("dialog", { name: "Project settings" })).toBeVisible();
  // The controls are slotted into the native dialog from the panel's shadow root.
  const close = panel.getByRole("button", { name: "Close project settings" });
  await expect(close).toBeFocused();
  const name = panel.getByRole("textbox", { name: "Display name" });
  await expect(name).toHaveValue("Second project");
  await page.keyboard.press("Tab");
  await expect(name).toBeFocused();
  const body = panel.locator(".ui-dialog-body");
  expect(await body.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await expect(navigationRows(page, "projects").first()).toHaveAttribute("data-current", "true");
});

test("workspace label contributions retain the row metadata styling hook", async ({ page }) => {
  await openNavigation(page, { labels: true });
  await revealSection(page, "workspaces");
  await expect(navigationRows(page, "workspaces").first().locator(".ui-nav-row-meta")
    .getByRole("link", { name: "Workspace guide" })).toHaveAttribute("href", "https://example.com/workspace");
});

test("a contributed session label keeps its link and keyboard control separate from row navigation", async ({ page }) => {
  await openNavigation(page, { labels: true, activeSession: "s1" });
  await revealSection(page, "sessions");
  const row = navigationRows(page, "sessions").filter({ hasText: "Second session" });
  const metadata = row.locator(".ui-nav-row-meta");
  await expect(metadata.getByText("2 messages")).toBeVisible();
  await expect(metadata.getByText("Leg 2")).toBeVisible();
  await metadata.getByRole("button", { name: "Inspect" }).click();
  await expect(metadata.getByRole("button", { name: "Inspected" })).toBeVisible();
  await expect(page).toHaveURL((url) => url.searchParams.get("session") === "s1");
  await expect(row.getByText("Leg 2")).toHaveAttribute("title", "Workflow membership");
  const link = row.getByRole("link", { name: "Saved packet" });
  await expect(link).toHaveAttribute("href", "https://example.com/packet");
  await expect(link).toHaveAttribute("rel", "noopener noreferrer");
  await expect(row.getByText("Unsafe link")).toBeVisible();
  await expect(row.getByRole("link", { name: "Unsafe link" })).toHaveCount(0);
  await row.getByRole("button", { name: "Open workflow" }).press("Enter");
  await expect(row.getByRole("button", { name: "Workflow opened" })).toBeFocused();
  await expect(page).toHaveURL((url) => url.searchParams.get("session") === "s1");
  await expect(row).not.toHaveAttribute("aria-current", "true");
});

test("Standard offers cleanup with no project or workspace selected", async ({ page }) => {
  await serveFixture(page, () => false, {
    async api(route, path) {
      if (path !== "/api/machines/local/projects") return false;
      await route.fulfill({ json: [] });
      return true;
    },
  });
  await page.goto("/primary-sidebar.html?view=navigation");
  const sessions = sidebar(page).locator("#navigation-sessions > h2");
  await expect(sessions.getByRole("button", { name: "Start a new session" })).toBeDisabled();
  await sessions.getByRole("button", { name: "Clean up", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Clean up sessions" })).toBeVisible();
});

test("Standard opens cleanup, previews without writing, and executes only after review", async ({ page }) => {
  const { cleanups } = await openNavigation(page, { activeSession: "s1" });
  await revealSection(page, "sessions");
  const cleanup = sidebar(page).getByRole("button", { name: "Clean up", exact: true });
  await cleanup.click();
  const dialog = page.locator("session-cleanup-dialog");
  await expect(dialog.getByRole("dialog", { name: "Clean up sessions" })).toBeVisible();
  const run = dialog.getByRole("button", { name: "Run cleanup" });
  await expect(run).toHaveCount(0);
  expect(cleanups).toEqual([]);
  await dialog.getByRole("button", { name: "Preview cleanup" }).click();
  await expect(dialog.getByRole("heading", { name: "2. Review cleanup" })).toBeVisible();
  expect(cleanups).toEqual([{ action: "preview", body: { archiveIdleDays: 30, deleteArchivedDays: null, skipPinned: true } }]);
  page.once("dialog", (confirmation) => { expect(confirmation.type()).toBe("confirm"); return confirmation.dismiss(); });
  await run.click();
  expect(cleanups).toHaveLength(1);
  page.once("dialog", (confirmation) => confirmation.accept());
  await run.click();
  await expect(dialog.getByRole("status")).toContainText("Archived 1 session");
  expect(cleanups).toEqual([
    { action: "preview", body: { archiveIdleDays: 30, deleteArchivedDays: null, skipPinned: true } },
    { action: "run", body: { archiveIdleDays: 30, deleteArchivedDays: null, skipPinned: true, projectCwds: ["/repo"] } },
  ]);
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(dialog).toHaveCount(0);
});

test("session rename opens from the row menu, saves the label, and discards Escape", async ({ page }) => {
  const { renames } = await openNavigation(page);
  await revealSection(page, "sessions");
  const row = navigationRows(page, "sessions").filter({ hasText: /Second session|Billing review/ });
  const trigger = row.getByRole("button", { name: /Actions for/ });
  const label = row.locator(".ui-nav-row-label");
  await trigger.click();
  await page.getByRole("button", { name: "Rename session…" }).click();
  const panel = page.locator("session-rename-dialog");
  await expect(panel.getByRole("dialog", { name: "Rename session" })).toBeVisible();
  const name = panel.getByRole("textbox", { name: "Session name" });
  await expect(name).toBeFocused();
  // The fixture session lists under its first message and has no stored name.
  await expect(name).toHaveValue("");
  const submit = panel.getByRole("button", { name: "Rename", exact: true });
  await expect(submit).toBeDisabled();
  await name.fill("Billing review");
  await expect(submit).toBeEnabled();
  await name.press("Enter");
  await expect(panel).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await expect(label).toHaveText("Billing review");

  // Reopening starts from the stored name; Escape discards the edit.
  await trigger.click();
  await page.getByRole("button", { name: "Rename session…" }).click();
  await expect(panel.getByRole("dialog", { name: "Rename session" })).toBeVisible();
  await expect(name).toHaveValue("Billing review");
  await name.fill("Discarded name");
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await expect(label).toHaveText("Billing review");
  expect(renames).toEqual([expect.objectContaining({ name: "Billing review" })]);
});

test("Standard asks for confirmation before removing a different workspace", async ({ page }) => {
  await openNavigation(page);
  await revealSection(page, "workspaces");
  const rows = navigationRows(page, "workspaces");
  const target = rows.filter({ hasText: "Second workspace" });
  const action = target.getByRole("button", { name: "Actions for Second workspace" });
  await action.click();
  const confirmRemoval = page.waitForEvent("dialog");
  const remove = page.getByRole("button", { name: "Remove worktree", exact: true }).click();
  const confirmation = await confirmRemoval;
  expect(confirmation.type()).toBe("confirm");
  expect(confirmation.message()).toBe("Remove the Second workspace worktree?");
  await confirmation.dismiss();
  await remove;
  await expect(action).toBeFocused();
  await expect(target).toBeVisible();
  await expect(rows.first()).toHaveAttribute("aria-current", "true");
  await expect(page).toHaveURL((url) => url.searchParams.get("workspace") === "w1");
});

test("Standard distinguishes deep forks and a missing parent without hiding either row", async ({ page }) => {
  await openNavigation(page, { activeSession: "s1", deepForks: true });
  await revealSection(page, "sessions");
  const rows = navigationRows(page, "sessions");
  const deep = rows.filter({ hasText: "Deep manual fork" });
  await expect(deep.getByText("depth 3", { exact: true })).toBeVisible();
  const orphan = rows.filter({ hasText: "Detached from unavailable parent" });
  await expect(orphan.getByRole("img", { name: "Parent unavailable" })).toBeVisible();
});

test("workspaces plus opens a name-first worktree dialog with an optional location override", async ({ page }) => {
  const fixture = await openNavigation(page, { workflows: true });
  await revealSection(page, "workspaces");
  const trigger = sidebar(page).getByRole("button", { name: /New worktree/ });
  await expect(trigger).toBeVisible();
  await trigger.focus();
  await trigger.click();
  const dialog = page.getByRole("dialog", { name: "New worktree" });
  const manual = dialog.getByRole("button", { name: "Create manually" });
  const name = dialog.getByRole("textbox", { name: "Worktree name" });
  const branch = dialog.getByRole("textbox", { name: "New branch" });
  const startingPoint = dialog.getByLabel("Starting point", { exact: true });
  const destination = dialog.getByRole("textbox", { name: "Folder path" });
  await expect(name).toBeFocused();
  await expect(manual).toHaveAttribute("aria-pressed", "true");
  await name.fill("draft");
  await page.keyboard.press("Tab");
  await expect(branch).toBeFocused();
  await name.fill("fix");
  await expect(branch).toHaveValue("fix");
  await expect(dialog.getByText("/mnt/worktrees/fix", { exact: true })).toBeVisible();
  await expect(destination).toBeHidden();
  expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await expect(startingPoint).toHaveValue("HEAD");
  await startingPoint.fill("refs/heads/main");
  await dialog.getByRole("button", { name: "Ask an agent" }).click();
  await expect(startingPoint).toHaveValue("refs/heads/main");
  await expect(branch).toBeHidden();
  await expect(dialog.getByRole("textbox", { name: "Purpose or description" })).toBeVisible();
  await expect(dialog.getByText("Worktree parent folder: /mnt/worktrees")).toBeVisible();
  await manual.click();
  await expect(startingPoint).toHaveValue("refs/heads/main");
  await name.fill("");
  await dialog.getByRole("button", { name: "Change location" }).click();
  await expect(destination).toBeFocused();
  await expect(destination).toHaveValue("/mnt/worktrees/");
  await dialog.getByRole("button", { name: "Browse folders" }).click();
  await dialog.getByRole("button", { name: "/mnt/team/" }).click();
  await expect(destination).toBeFocused();
  await expect(destination).toHaveValue("/mnt/team/");
  await name.fill("fix");
  await expect(destination).toHaveValue("/mnt/team/fix");
  await destination.fill("/mnt/team/custom-fix");
  await branch.fill("topic/fix");
  await dialog.getByRole("button", { name: "Hide location options" }).click();
  await name.fill("renamed");
  await expect(branch).toHaveValue("topic/fix");
  await expect(dialog.getByText("/mnt/team/custom-fix", { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Create worktree" }).click();
  await expect(dialog.getByRole("status")).toContainText("/mnt/team/custom-fix");
  expect(fixture.worktreeCreates).toEqual([{ destination: "/mnt/team/custom-fix", branch: "topic/fix", base: "refs/heads/main" }]);
  await expect(name).toBeHidden();
  await expect(startingPoint).toBeHidden();
  await expect(manual).toBeHidden();
  await expect(dialog.getByRole("button", { name: "Go to worktree" })).toBeFocused();
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await expect(navigationRows(page, "workspaces").first()).toHaveAttribute("data-current", "true");
});

test("Enter opens the newly created worktree from the confirmation", async ({ page }) => {
  const fixture = await openNavigation(page, { workflows: true });
  await revealSection(page, "workspaces");
  const list = sidebar(page);
  const trigger = list.getByRole("button", { name: /New worktree/ });
  await expect(trigger).toBeVisible();
  await trigger.click();
  const dialog = page.getByRole("dialog", { name: "New worktree" });
  await dialog.getByRole("textbox", { name: "Worktree name" }).fill("test-worktree");
  await dialog.getByRole("button", { name: "Create worktree" }).click();
  await expect(dialog.getByRole("button", { name: "Go to worktree" })).toBeFocused();
  await expect(navigationRows(page, "workspaces").first()).toHaveAttribute("data-current", "true");
  await page.keyboard.press("Enter");
  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveURL((url) => url.searchParams.get("workspace") === "created-worktree");
  expect(fixture.worktreeCreates).toEqual([{ destination: "/mnt/worktrees/test-worktree", branch: "test-worktree", base: "HEAD" }]);
});

test("Enter opens the new agent conversation from the confirmation", async ({ page }) => {
  const fixture = await openNavigation(page, { workflows: true });
  await revealSection(page, "workspaces");
  const trigger = sidebar(page).getByRole("button", { name: /New worktree/ });
  await expect(trigger).toBeVisible();
  await trigger.click();
  const dialog = page.getByRole("dialog", { name: "New worktree" });
  const agent = dialog.getByRole("button", { name: "Ask an agent" });
  await agent.click();
  const purpose = dialog.getByRole("textbox", { name: "Purpose or description" });
  await purpose.fill("Fix a regression");
  await dialog.getByRole("button", { name: "Start conversation" }).click();
  await expect(dialog.getByRole("status")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Go to conversation" })).toBeFocused();
  await expect(purpose).toBeHidden();
  await expect(agent).toBeHidden();
  await expect(dialog.getByRole("button", { name: "Close", exact: true })).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveURL((url) => url.searchParams.get("session") === "fresh-conversation");
  expect(fixture.worktreeDispatches).toHaveLength(1);
});

test("attention stays independent of unread and lets the collapsed agent cue receive clicks", async ({ page }) => {
  const { attention } = await openNavigation(page, { activeSession: "s2" });
  await revealSection(page, "sessions");
  const rows = navigationRows(page, "sessions");
  const parent = rows.filter({ hasText: longName });
  const child = rows.filter({ hasText: "Agent child" });
  const disclosure = sidebar(page).locator(".ui-nav-row-disclosure");
  await expect(disclosure).toHaveCSS("height", "24px");
  const widthDifference = await disclosure.evaluate((button) =>
    Math.abs(button.getBoundingClientRect().width - (button.closest(".ui-nav-list")?.clientWidth ?? 0)));
  expect(widthDifference).toBeLessThanOrEqual(1);
  for (const unread of [false, true, false]) {
    attention(unread);
    for (const { section } of sections) {
      await revealSection(page, section);
      const row = navigationRows(page, section).filter({ hasText: longName });
      await expect(row).toHaveAttribute("data-activity", "intervention-required");
      await expect(row).toHaveAttribute("data-unread", String(unread));
      await expect(row).toHaveAttribute("data-busy", "true");
      const mark = row.locator(".activity-indicator.intervention-required");
      await expect(mark).toHaveCSS("animation-name", "none");
      await expect(row.getByRole("img", { name: unread ? /Unread session activity.*Needs input/ : "Needs input" })).toHaveCount(1);
      await expect(row.locator(".unread-ring")).toHaveCount(unread ? 1 : 0);
      if (unread && section !== "sessions") {
        const work = mark.locator(".activity-indicator.session");
        await expect(work).not.toHaveCSS("animation-name", "none");
        const inset = await work.evaluate((element) => {
          for (const animation of element.getAnimations()) { animation.pause(); animation.currentTime = 500; }
          const ring = element.parentElement?.getBoundingClientRect();
          if (!ring) throw new Error("Missing intervention ring");
          const dot = element.getBoundingClientRect();
          return Math.min(dot.left - ring.left, ring.right - dot.right, dot.top - ring.top, ring.bottom - dot.bottom);
        });
        expect(inset).toBeGreaterThan(0);
      }
    }
    await revealSection(page, "sessions");
    await expect(child).toHaveCount(0);
    await expect(disclosure.locator(".activity-indicator.intervention-required")).toBeVisible();
    await expect(disclosure).toHaveCSS("height", "24px");
    await expect(disclosure.locator(".unread-ring")).toHaveCount(unread ? 1 : 0);
  }
  await disclosure.locator(".activity-indicator.intervention-required").click();
  await expect(disclosure).toHaveAttribute("aria-expanded", "true");
  await expect(child).toHaveAttribute("data-activity", "intervention-required");
  await expect(child.getByText(/^Needs input ·/)).toBeVisible();
  const action = parent.getByRole("button", { name: /Actions for/ });
  await action.click();
  await expect(action).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("Escape");
  await parent.locator(".activity-indicator.intervention-required").click();
  await expect(page).toHaveURL((url) => url.searchParams.get("session") === "s1");
});

test("scoped theme rules reach the bundled rows and can hide paint without hiding status", async ({ page }) => {
  const { attention } = await openNavigation(page, { activeSession: "s2", css: `
    .ui-nav-row-label { color: rgb(200, 210, 220); white-space: normal; }
    .activity-indicator { border: 2px dashed rgb(240, 80, 120); opacity: 0; }
  ` });
  attention(true);
  for (const { section } of sections) {
    await revealSection(page, section);
    const row = navigationRows(page, section).filter({ hasText: longName });
    await expect(row.locator(".ui-nav-row-label")).toHaveCSS("color", "rgb(200, 210, 220)");
    await expect(row.locator(".ui-nav-row-label")).toHaveCSS("white-space", "normal");
    const mark = row.locator(".activity-indicator.intervention-required");
    await expect(mark).toHaveCSS("border-top-color", "rgb(240, 80, 120)");
    await expect(mark).toHaveCSS("opacity", "0");
    await expect(row.getByRole("img", { name: /Unread session activity.*Needs input/ })).toHaveCount(1);
    await expect(row.locator(".unread-ring")).toHaveCount(1);
  }
});

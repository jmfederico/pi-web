import { expect, test, type Locator, type Page } from "@playwright/test";

const lists = [
  { host: "project-list", context: "projects", first: "p1", second: "p2" },
  { host: "workspace-list", context: "workspaces", first: "w1", second: "w2" },
  { host: "session-list", context: "sessions", first: "s1", second: "s2" },
] as const;

test.beforeEach(async ({ page }) => {
  await page.goto("/navigation.html");
  await expect(page.locator("body")).toHaveAttribute("data-ready", "true");
});

test("shared row hooks preserve full-width geometry, long names, and keyboard navigation", async ({ page }) => {
  for (const { host, context, second } of lists) {
    const component = page.locator(host);
    const scope = component.locator(`[data-ui-context="${context}"]`);
    const rows = scope.locator(".ui-nav-list .ui-nav-row");
    const first = rows.first();
    const next = rows.nth(1);
    await expect(first).toHaveAttribute("data-current", "true");
    const geometry = await first.evaluate((element) => {
      const main = element.querySelector(":scope > .ui-nav-row-main");
      const actions = element.querySelector(":scope > .ui-nav-row-actions");
      const label = element.querySelector(".ui-nav-row-label");
      const list = element.closest(".ui-nav-list");
      if (!main || !actions || !label || !list) throw new Error("Missing row anatomy");
      return {
        rowWidth: element.getBoundingClientRect().width, listWidth: list.clientWidth,
        mainRight: main.getBoundingClientRect().right, actionsLeft: actions.getBoundingClientRect().left,
        labelOverflow: label.scrollWidth > label.clientWidth,
        scrollerOverflow: list.scrollWidth > list.clientWidth,
      };
    });
    expect(geometry.rowWidth).toBeCloseTo(geometry.listWidth, 0);
    expect(geometry.mainRight).toBeLessThanOrEqual(geometry.actionsLeft + 1);
    expect(geometry.labelOverflow).toBe(true);
    expect(geometry.scrollerOverflow).toBe(false);
    const before = await first.boundingBox();
    await first.focus();
    await first.press("ArrowDown");
    await expect(next).toBeFocused();
    await expect(first).toHaveAttribute("data-current", "true");
    await next.press("Enter");
    await expect(page.locator("#last-selected")).toHaveText(`${context}:${second}`);
    await expect(next).toHaveAttribute("data-current", "true");
    await expect(next).toHaveAttribute("aria-current", "true");
    await expect(first).toHaveAttribute("data-current", "false");
    expect(await first.boundingBox()).toEqual(before);

  }
});

test("project settings opens from the row menu and returns keyboard focus to its trigger", async ({ page }) => {
  const trigger = page.locator('project-list [data-project-id="p2"] .action-menu-toggle');
  await trigger.click();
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
  await page.screenshot({ path: test.info().outputPath("project-settings.png") });
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await expect(page.locator('project-list [data-project-id="p1"]')).toHaveAttribute("data-current", "true");
});

test("session rename opens from the row menu, saves the label, and discards Escape", async ({ page }) => {
  const trigger = page.locator('session-list [data-session-id="s2"] .action-menu-toggle');
  const label = page.locator('session-list [data-session-id="s2"] .ui-nav-row-label');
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
});

test("workspaces plus opens a name-first worktree dialog with an optional location override", async ({ page }) => {
  const trigger = page.locator("workspace-list").getByRole("button", { name: "New worktree" });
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
  await page.screenshot({ path: test.info().outputPath("new-worktree.png") });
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
  await expect(name).toBeHidden();
  await expect(startingPoint).toBeHidden();
  await expect(manual).toBeHidden();
  await expect(dialog.getByRole("button", { name: "Go to worktree" })).toBeFocused();
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await expect(page.locator('workspace-list [data-workspace-id="w1"]')).toHaveAttribute("data-current", "true");
});

test("Enter opens the newly created worktree from the confirmation", async ({ page }) => {
  const list = page.locator("workspace-list");
  await list.getByRole("button", { name: "New worktree" }).click();
  const dialog = page.getByRole("dialog", { name: "New worktree" });
  await dialog.getByRole("textbox", { name: "Worktree name" }).fill("test-worktree");
  await dialog.getByRole("button", { name: "Create worktree" }).click();
  await expect(dialog.getByRole("button", { name: "Go to worktree" })).toBeFocused();
  await expect(list.locator('[data-workspace-id="w1"]')).toHaveAttribute("data-current", "true");
  await page.keyboard.press("Enter");
  await expect(dialog).toHaveCount(0);
  await expect(list.locator('[data-workspace-id="created-worktree"]')).toHaveAttribute("data-current", "true");
});

test("Enter opens the new agent conversation from the confirmation", async ({ page }) => {
  await page.locator("workspace-list").getByRole("button", { name: "New worktree" }).click();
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
  await expect(page.locator("#last-selected")).toHaveText("sessions:fresh-conversation");
});

test("less-specific themes override navigation presentation across component roots", async ({ page }) => {
  const labels = lists.map(({ host }) => page.locator(host).locator(".ui-nav-row-label").first());
  const positions = await Promise.all(labels.map((label) => label.evaluate((element) => element.getBoundingClientRect().left)));
  await page.route("**/navigation-theme.css", (route) => route.fulfill({
    contentType: "text/css",
    body: `.ui-nav-row-label { color: rgb(200, 210, 220); white-space: normal; }
      .ui-nav-row-main { padding-inline-start: 24px; }`,
  }));
  await page.evaluate(() => window.navigationFixture.applyTheme(new URL("navigation-theme.css", location.href).href));
  for (const [index, { host }] of lists.entries()) {
    const component = page.locator(host);
    const row = component.locator(".ui-nav-row").first();
    expect((await row.locator(".ui-nav-row-label").boundingBox())?.x).toBeGreaterThan(positions[index] ?? 0);
    await expect(row.locator(".ui-nav-row-label")).toHaveCSS("color", "rgb(200, 210, 220)");
    await expect(row.locator(".ui-nav-row-label")).toHaveCSS("white-space", "normal");
  }
  const screenshot = test.info().outputPath("navigation-themed.png");
  await page.screenshot({ path: screenshot });
  await test.info().attach("navigation-themed", { path: screenshot, contentType: "image/png" });
});

// Each locator crosses the real consumer's registered shadow root. The disclosure
// also exercises the rolled-up attention of an unmounted, collapsed agent child.
function interventionCues(page: Page) {
  return [
    page.locator("machine-switcher .machine-switcher-button"),
    ...lists.map(({ host }) => page.locator(host).locator(".ui-nav-row").first()),
    page.locator("session-list .ui-nav-row-disclosure"),
  ];
}

test("intervention is static, independent of unread, and does not intercept navigation actions", async ({ page }) => {
  for (const unread of [false, true, false]) {
    await page.evaluate((value) => window.navigationFixture.intervention(value), unread);
    for (const cue of interventionCues(page)) {
      const mark = cue.locator(".activity-indicator.intervention-required");
      await expect(mark).toHaveCount(1);
      await expect(mark).toHaveCSS("animation-name", "none");
      await expect(cue.getByRole("img", { name: /Needs input/ })).toHaveCount(1);
      await expect(cue.locator(".unread-ring")).toHaveCount(unread ? 1 : 0);
      const isSessionCue = await cue.evaluate((element) => {
        const root = element.getRootNode();
        return root instanceof ShadowRoot && root.host.localName === "session-list";
      });
      const work = cue.locator(".activity-indicator.session");
      await expect(work).toHaveCount(isSessionCue ? 0 : 1);
      if (!isSessionCue) {
        await expect(work).not.toHaveCSS("animation-name", "none");
        // Check the composition at the pulse's largest size, not just idle CSS.
        const geometry = await work.evaluate((element) => {
          for (const animation of element.getAnimations()) { animation.pause(); animation.currentTime = 500; }
          const ring = element.parentElement;
          if (!ring) throw new Error("Missing intervention ring");
          const dot = element.getBoundingClientRect();
          const bounds = ring.getBoundingClientRect();
          return { left: dot.left - bounds.left, right: bounds.right - dot.right, top: dot.top - bounds.top, bottom: bounds.bottom - dot.bottom };
        });
        expect(Math.min(...Object.values(geometry))).toBeGreaterThan(0);
        expect(geometry.left).toBeCloseTo(geometry.right, 1);
        expect(geometry.top).toBeCloseTo(geometry.bottom, 1);
      }
    }
    for (const { host } of lists) {
      const row = page.locator(host).locator(".ui-nav-row").first();
      await expect(row).toHaveAttribute("data-activity", "intervention-required");
      await expect(row).toHaveAttribute("data-unread", String(unread));
    }
    if (unread) {
      const screenshot = test.info().outputPath("intervention-work-unread.png");
      await page.screenshot({ path: screenshot });
      await test.info().attach("intervention-work-unread", { path: screenshot, contentType: "image/png" });
    }
  }
  const sessionRow = page.locator('session-list [data-session-id="s1"]');
  await expect(sessionRow).toHaveAttribute("data-busy", "true");
  await expect(page.locator('session-list [data-session-id="agent"]')).toHaveCount(0);
  const disclosure = page.locator("session-list .ui-nav-row-disclosure");
  await expect(disclosure).toHaveAttribute("aria-expanded", "false");
  // Click the painted cue, not a forced click or a synthetic DOM event.
  for (const { host, context, first } of lists) {
    const row = page.locator(host).locator(".ui-nav-row").first();
    await row.locator(".intervention-required").click();
    await expect(page.locator("#last-selected")).toHaveText(`${context}:${first}`);
    const action = row.locator(".ui-nav-row-action");
    await action.click();
    await expect(action).toHaveAttribute("aria-expanded", "true");
    await page.keyboard.press("Escape");
  }
  await disclosure.locator(".intervention-required").click();
  await expect(disclosure).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator('session-list [data-session-id="agent"]')).toHaveAttribute("data-activity", "intervention-required");
  await page.locator("machine-switcher .intervention-required").first().click();
  await expect(page.locator("machine-switcher .machine-switcher-button")).toHaveAttribute("aria-expanded", "true");
});

test("contributed unlayered themes replace or hide intervention cues and clearing restores base", async ({ page }) => {
  await page.evaluate(() => window.navigationFixture.intervention(true));
  const cues = interventionCues(page);
  const marks = cues.map((cue) => cue.locator(".activity-indicator.intervention-required"));
  const appearance = (mark: Locator) => mark.evaluate((element) => {
    const style = getComputedStyle(element);
    return { border: style.border, background: style.backgroundColor, radius: style.borderRadius, opacity: style.opacity };
  });
  const base = await Promise.all(marks.map(appearance));
  // One class is deliberately less specific than the base's compound selectors.
  await page.route("**/intervention-theme.css", (route) => route.fulfill({
    contentType: "text/css",
    body: `.activity-indicator { border: 2px dashed rgb(240, 80, 120); background: rgb(20, 180, 210); border-radius: 0; }`,
  }));
  await page.evaluate(() => window.navigationFixture.applyTheme(new URL("intervention-theme.css", location.href).href));
  for (const mark of marks) {
    await expect(mark).toHaveCSS("border-top-color", "rgb(240, 80, 120)");
    await expect(mark).toHaveCSS("border-top-style", "dashed");
    await expect(mark).toHaveCSS("background-color", "rgb(20, 180, 210)");
    await expect(mark).toHaveCSS("border-radius", "0px");
  }
  await page.route("**/hidden-intervention-theme.css", (route) => route.fulfill({
    contentType: "text/css", body: `.activity-indicator { opacity: 0; }`,
  }));
  await page.evaluate(() => window.navigationFixture.applyTheme(new URL("hidden-intervention-theme.css", location.href).href));
  for (const [index, cue] of cues.entries()) {
    const mark = marks[index];
    if (!mark) throw new Error("Missing intervention cue");
    await expect(mark).toHaveCSS("opacity", "0");
    // Hiding the paint must not remove the accessible status or unread signal.
    await expect(cue.getByRole("img", { name: /Needs input/ })).toHaveCount(1);
    await expect(cue.locator(".unread-ring")).toHaveCount(1);
  }
  for (const { host } of lists) {
    const row = page.locator(host).locator(".ui-nav-row").first();
    await expect(row).toHaveAttribute("data-activity", "intervention-required");
    await expect(row).toHaveAttribute("data-unread", "true");
  }
  await page.evaluate(() => { window.navigationFixture.clearTheme(); });
  expect(await Promise.all(marks.map(appearance))).toEqual(base);
  for (const mark of marks) await expect(mark).toHaveCSS("animation-name", "none");
});

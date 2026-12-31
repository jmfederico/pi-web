import { expect, test, type Page } from "@playwright/test";
import { folderProjectPath, navigationRows, openNavigation, revealSection, sidebar } from "./sidebar-navigation.fixture";

async function addTheme(page: Page, host: string, css: string): Promise<void> {
  await page.locator(host).evaluate((element, css) => {
    const root = element.shadowRoot;
    if (!root) throw new Error("Missing themed root");
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
    root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
  }, css);
}

async function ready(page: Page, fixture: string): Promise<void> {
  await page.goto(fixture);
  await expect(page.locator("body")).toHaveAttribute("data-ready", "true");
}

test("theme-grown action panels stay within the viewport without moving navigation rows", async ({ page }) => {
  await openNavigation(page, { activeSession: "s1" });
  const viewport = page.viewportSize();
  if (!viewport) throw new Error("Missing viewport");
  for (const [section, context] of [["projects", "project-actions"], ["workspaces", "workspace-actions"], ["sessions", "session-actions"]] as const) {
    await revealSection(page, section);
    const row = navigationRows(page, section).and(page.locator('[data-current="false"]')).first();
    const trigger = row.getByRole("button", { name: /Actions for/ });
    await trigger.scrollIntoViewIfNeeded();
    const before = await row.boundingBox();
    const selection = page.url();
    await trigger.click();
    const selector = `.ui-nav-row-menu[data-ui-context="${context}"]`;
    const panel = page.locator("pi-web-app").locator(selector);
    await expect(panel).toBeVisible();
    await expect(page).toHaveURL(selection);
    // Change the real host-owned popup after opening it to exercise resizing.
    await addTheme(page, "pi-web-app", `${selector} { border: 5px solid currentColor; padding: 4px; }`);
    await expect(panel).toHaveCSS("border-top-width", "5px");
    await expect.poll(async () => {
      const box = await panel.boundingBox();
      return box !== null && box.x >= 0 && box.y >= 0
        && box.x + box.width <= viewport.width && box.y + box.height <= viewport.height;
    }).toBe(true);
    expect(await row.boundingBox()).toEqual(before);
    await panel.locator("button.ui-menu-item:not(:disabled)").first().focus();
    await page.keyboard.press("Escape");
    await expect(trigger).toBeFocused();
    await expect(panel).toHaveCount(0);
  }
});

test("root trust stays readable and reachable without workspace navigation", async ({ page }) => {
  await openNavigation(page, { folderProject: true });
  await expect(sidebar(page).locator("#navigation-workspaces")).toHaveCount(0);
  await revealSection(page, "projects");
  const trigger = navigationRows(page, "projects").getByRole("button", { name: "Actions for Second project" });
  await trigger.click();
  const panel = page.locator('.ui-nav-row-menu[data-ui-context="project-actions"]');
  const checkbox = panel.getByRole("checkbox", { name: "Trust root folder", exact: true });
  await expect(checkbox).toBeEnabled();
  await expect(checkbox).toHaveAccessibleDescription(new RegExp(`^${folderProjectPath}\\b`, "u"));
  await checkbox.check();
  await expect(checkbox).toBeEnabled();
  await expect(checkbox).toBeChecked();
  await expect(panel).toBeVisible();
  const viewport = page.viewportSize();
  if (!viewport) throw new Error("Missing viewport");
  await expect.poll(async () => {
    const box = await panel.boundingBox();
    return box !== null && box.x >= 0 && box.y >= 0
      && box.x + box.width <= viewport.width && box.y + box.height <= viewport.height;
  }).toBe(true);
  await expect(panel).toHaveJSProperty("scrollWidth", await panel.evaluate((element) => element.clientWidth));
  await page.screenshot({ path: test.info().outputPath("root-trust.png") });
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
});

test("the current-picker hook permits a less-specific theme override without following keyboard focus", async ({ page }) => {
  await ready(page, "/overlays.html");
  const owner = page.locator("machine-switcher").first();
  await addTheme(page, ".clip machine-switcher", '.ui-menu-item[data-current="true"] { background-color: rgb(31, 41, 51); }');
  await owner.locator(".ui-popup-trigger").first().press("ArrowDown");
  const picker = owner.locator('[data-ui-context="machine-picker"]');
  const current = picker.locator('.ui-menu-item[data-current="true"]');
  const other = picker.locator('.ui-menu-item[data-current="false"]');
  const id = await current.getAttribute("data-machine-id");
  // This sentinel must win over the more-specific local selected-state rule.
  await expect(current).toHaveCSS("background-color", "rgb(31, 41, 51)");
  await current.press("ArrowDown");
  await expect(other).toBeFocused();
  await expect(current).toHaveAttribute("data-machine-id", id ?? "");
  await expect(other).not.toHaveCSS("background-color", "rgb(31, 41, 51)");
});

test("Playground menu cues survive theme changes and forced colours without adding a gutter", async ({ page }) => {
  await ready(page, "/overlays.html");
  const owner = page.locator("machine-switcher").first();
  await owner.locator(".ui-popup-trigger").first().click();
  const current = owner.locator('[data-ui-context="machine-picker"] .ui-menu-item[data-current="true"]');
  const before = await current.boundingBox();
  const cue = (element: Element) => {
    const style = getComputedStyle(element, "::after");
    return { content: style.content, border: parseFloat(style.borderInlineStartWidth) };
  };
  for (const scheme of ["dark", "light"]) {
    await page.evaluate((id) => window.overlayFixture.applyTheme(id), `playground:playground-${scheme}`);
    expect((await current.evaluate(cue)).content).not.toBe("none");
    expect((await current.evaluate(cue)).border).toBeGreaterThan(0);
    expect(await current.boundingBox()).toEqual(before);
    await owner.getByRole("button", { name: "Actions for Remote", exact: true }).click();
    const nested = owner.locator('[data-ui-context="machine-actions"]');
    await expect(nested.locator(".ui-menu-item.danger")).not.toHaveCSS("text-decoration-line", "none");
    const path = test.info().outputPath(`menus-${scheme}.png`);
    await page.screenshot({ path });
    await test.info().attach(`menus-${scheme}`, { path, contentType: "image/png" });
    await page.keyboard.press("Escape");
  }
  await owner.evaluate((element) => { element.setAttribute("dir", "rtl"); });
  expect(await current.evaluate((element) => {
    const style = getComputedStyle(element, "::after");
    return parseFloat(style.right) < parseFloat(style.left);
  })).toBe(true);
  await page.emulateMedia({ forcedColors: "active" });
  expect((await current.evaluate(cue)).border).toBeGreaterThan(0);
  await page.emulateMedia({ forcedColors: "none" });
  await page.evaluate(() => window.overlayFixture.applyTheme("themes:pi-web-dark"));
  expect((await current.evaluate(cue)).content).toBe("none");
  await owner.getByRole("button", { name: "Actions for Remote", exact: true }).click();
  await expect(owner.locator('[data-ui-context="machine-actions"] .danger')).toHaveCSS("text-decoration-line", "none");
});

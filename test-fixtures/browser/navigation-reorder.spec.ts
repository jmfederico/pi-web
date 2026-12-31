import { expect, test, type Locator, type Page } from "@playwright/test";

import { detailsId, openReorder as open } from "./sidebar-reorder.fixture";

const rows = "pi-web-bundled-standard-sidebar .ui-nav-row";
const projectBody = "pi-web-bundled-standard-sidebar #rows-projects";
const menuPanel = ".action-menu-panel, navigation-row-menu";

test("a linked workspace is revealed on startup and after its section reopens", async ({ page }) => {
  await open(page, "?list=workspaces&long&last-workspace");
  const section = page.locator("pi-web-bundled-standard-sidebar #navigation-workspaces");
  const selected = section.locator("[aria-current=true]");
  await expect(selected).toContainText("Item 24");
  await expect(selected).toBeInViewport();
  const body = section.locator("#rows-workspaces");
  await body.evaluate((element) => { element.scrollTop = 0; });
  await expect(selected).not.toBeInViewport();
  const heading = section.getByRole("button", { name: /^Workspaces/ });
  await heading.click();
  await expect(heading).toHaveAttribute("aria-expanded", "false");
  await heading.click();
  await expect(selected).toBeInViewport();
});

test("a linked archived agent opens both disclosures and scrolls into view", async ({ page }) => {
  await open(page, "?list=sessions&long&archive-link");
  const section = page.locator("pi-web-bundled-standard-sidebar #navigation-sessions");
  await expect(section.getByRole("button", { name: "Archived (2)" })).toHaveAttribute("aria-expanded", "true");
  await expect(section.getByRole("button", { name: /^Agent subsessions/ })).toHaveAttribute("aria-expanded", "true");
  const selected = section.locator("[aria-current=true]");
  await expect(selected).toContainText("Linked archived child");
  await expect(selected).toBeInViewport();
});

test("workspace resizing persists on desktop and has no handle on touch layout", async ({ page, hasTouch }) => {
  await open(page, "?list=workspaces&long");
  const section = page.locator("pi-web-bundled-standard-sidebar #navigation-workspaces");
  const resize = page.locator("pi-web-bundled-standard-sidebar").getByRole("separator", { name: /Resize Workspaces/i });
  if (hasTouch) {
    await expect(resize).toHaveCount(0);
    return;
  }
  await expect.poll(async () => Number(await resize.getAttribute("aria-valuenow"))).toBeGreaterThan(44);
  await resize.press("Home");
  await expect(resize).toHaveAttribute("aria-valuenow", "44");
  const heading = section.getByRole("button", { name: /^Workspaces/ });
  await heading.click();
  await expect(resize).toHaveCount(0);
  await heading.click();
  await expect(resize).toHaveAttribute("aria-valuenow", "44");
  await page.reload();
  await expect(resize).toHaveAttribute("aria-valuenow", "44");
  await resize.dblclick();
  await expect.poll(async () => Number(await resize.getAttribute("aria-valuenow"))).toBeGreaterThan(44);
});

async function openMachines(page: Page, query: string) {
  await page.goto(`/navigation-reorder.html${query}`);
  await expect(page.locator("body")).toHaveAttribute("data-ready", "true");
}

async function sessionLabels(page: Page) {
  return page.locator("#rows-sessions .ui-nav-row-label").evaluateAll((labels) => labels.map((label) => label.textContent.trim().replace(/^↳ /, "").split(" — ")[0]));
}

async function point(row: Locator, edge: "top" | "middle" | "bottom" = "middle") {
  const box = await row.boundingBox();
  if (!box) throw new Error("Missing row geometry");
  return { x: box.x + 40, y: box.y + (edge === "top" ? 4 : edge === "bottom" ? box.height - 4 : box.height / 2) };
}

async function drag(page: Page, from: Locator, to: Locator, edge: "top" | "bottom") {
  const start = await point(from);
  const end = await point(to, edge);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 8 });
  await page.mouse.up();
}

function order(page: Page, section = "projects") {
  return page.locator(`#rows-${section} [data-reorder-id]`).evaluateAll((items) => items.map((row) => row.getAttribute("data-reorder-id")));
}

for (const kind of ["projects", "workspaces", "sessions"]) {
  test(`${kind}: dragging applies the requested order without selecting; session children stay attached`, async ({ page }) => {
    const fixture = await open(page, `?list=${kind}`);
    const url = page.url();
    const section = page.locator(`#rows-${kind}`);
    const row = (id: string) => section.locator(`[data-reorder-id="${id}"]`);
    await drag(page, row("3"), row("1"), "top");
    await expect.poll(() => order(page, kind)).toEqual(["3", "1", "2"]);
    expect(fixture.saved()).toEqual(["3", "1", "2"]);
    await expect(page).toHaveURL(url);
    await expect(page.locator(".list-drag-preview")).toHaveCount(0);
    await expect(page.locator(`#navigation-${kind} .list-reorder-status`)).not.toBeEmpty();
    if (kind === "sessions") {
      await expect(section.getByText("Child of item 2", { exact: false })).toBeVisible();
      expect(await sessionLabels(page)).toEqual(["Item 3", "Item 1", "Item 2", "Child of item 2", "Unpinned session"]);
      await drag(page, row("2"), row("3"), "top");
      await expect.poll(() => sessionLabels(page)).toEqual(["Item 2", "Child of item 2", "Item 3", "Item 1", "Unpinned session"]);
    }
  });
}

test("row text resists native selection while the project menu path remains selectable and copyable", async ({ page }) => {
  const fixture = await open(page);
  const row = page.locator('[data-reorder-id="1"]');
  const label = row.locator(".ui-nav-row-label");
  await expect(page.locator(`${projectBody} .list-status`)).toHaveCount(0);
  await label.hover({ position: { x: 15, y: 8 } });
  // The second mouse press selects a word before click dispatch. Isolate that
  // press so a first click cannot navigate and move the row under the pointer.
  await page.mouse.down({ clickCount: 2 });
  expect(await page.evaluate(() => window.getSelection()?.toString().trim())).toBe("");
  await page.mouse.move(0, 0);
  await page.mouse.up({ clickCount: 2 });
  await fixture.showRows();
  await row.locator(".ui-nav-row-action").click();
  const menu = page.locator(menuPanel);
  const path = menu.locator(".workspace-detail-row dd bdi");
  await path.dblclick();
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).not.toBe("");
  // Browser hit targeting and menu feedback are real; clipboard permission is a controlled boundary.
  await page.evaluate(() => {
    navigator.clipboard.writeText = (text: string) => {
      document.body.dataset["copiedText"] = text;
      return Promise.resolve();
    };
  });
  await menu.getByRole("button", { name: "Copy path", exact: true }).click();
  await expect(page.locator("body")).toHaveAttribute("data-copied-text", "/repo/1");
  await expect(menu.getByRole("button", { name: "Copied", exact: true })).toBeVisible();
  await expect(menu).toBeVisible();
  const screenshot = test.info().outputPath("project-path-menu.png");
  await page.screenshot({ path: screenshot });
  await test.info().attach("project-path-menu", { path: screenshot, contentType: "image/png" });
});

for (const kind of ["project", "workspace", "session", "machine"]) {
  test(`${kind}: menu groups separate actions, options and selectable details`, async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    if (kind === "machine") await openMachines(page, "?details");
    else await open(page, `?list=${kind}s&details`);
    const originalUrl = page.url();
    await (kind === "machine" ? page.locator(".action-menu-toggle") : page.locator(`#rows-${kind}s .ui-nav-row-action`)).first().click();
    const menu = page.locator(menuPanel);
    const groups = menu.locator("[data-menu-group]");
    const hasOptions = kind === "project" || kind === "workspace";
    expect(await groups.evaluateAll((elements) => elements.map((element) => element.getAttribute("data-menu-group"))))
      .toEqual(hasOptions ? ["actions", "options", "details"] : ["actions", "details"]);
    expect(await groups.evaluateAll((elements) => elements.map((element) => getComputedStyle(element).borderBlockStartWidth)))
      .toEqual(hasOptions ? ["0px", "1px", "1px"] : ["0px", "1px"]);
    expect(await menu.locator(".ui-menu-item").evaluateAll((elements) => elements.every((element) => getComputedStyle(element).boxShadow === "none"))).toBe(true);
    if (hasOptions) await expect(menu.locator('[data-menu-group="options"]').getByRole("checkbox")).toBeVisible();
    if (kind === "project") await expect(menu.locator('[data-menu-group="actions"]').getByRole("button", { name: "Close project", exact: true })).toBeVisible();
    const id = detailsId;
    const copyId = menu.locator("[data-id-detail]");
    await expect(copyId).not.toContainText(id);
    await expect(copyId.getByRole("button", { name: `Copy ${kind} ID`, exact: true })).toBeVisible();
    expect(await menu.evaluate((element) => element.getBoundingClientRect().right <= window.innerWidth)).toBe(true);
    expect(await menu.locator("dd").evaluateAll((elements) => elements.every((element) => element.scrollWidth <= element.clientWidth + 1))).toBe(true);
    const screenshot = test.info().outputPath(`${kind}-menu.png`);
    await page.screenshot({ path: screenshot });
    await test.info().attach(`${kind}-menu`, { path: screenshot, contentType: "image/png" });
    await page.evaluate(() => {
      navigator.clipboard.writeText = (text: string) => {
        document.body.dataset["copiedText"] = text;
        return Promise.resolve();
      };
    });
    await copyId.getByRole("button", { name: `Copy ${kind} ID`, exact: true }).click();
    await expect(page.locator("body")).toHaveAttribute("data-copied-text", id);
    await expect(copyId.getByRole("button", { name: "Copied", exact: true })).toBeVisible();
    if (kind === "session") {
      await menu.getByRole("button", { name: "Copy session link", exact: true }).click();
      await expect(page.locator("body")).toHaveAttribute("data-copied-text", new URL(`./?machine=local&session=${id}&view=chat`, page.url()).href);
      await expect(copyId.getByRole("button", { name: "Copy session ID", exact: true })).toBeVisible();
      await expect(menu.getByRole("button", { name: "Copied", exact: true })).toHaveCount(1);
    }
    await expect(menu).toBeVisible();
    await expect(page).toHaveURL(originalUrl);
  });
}

test("machine: absent actions leave no empty group or leading divider", async ({ page }) => {
  await openMachines(page, "?noactions");
  await page.locator(".action-menu-toggle").first().click();
  const groups = page.locator(".action-menu-panel > [data-menu-group]");
  await expect(groups).toHaveCount(1);
  await expect(groups.first()).toHaveAttribute("data-menu-group", "details");
  await expect(groups.first()).toHaveCSS("border-block-start-width", "0px");
});

test("a pinned tree's append marker lands after its children", async ({ page }) => {
  await open(page, "?list=sessions");
  const section = page.locator("#rows-sessions");
  const row = (id: string) => section.locator(`[data-reorder-id="${id}"]`);
  await drag(page, row("3"), row("1"), "top");
  await expect.poll(() => order(page, "sessions")).toEqual(["3", "1", "2"]);
  const child = section.locator(".ui-nav-row").filter({ hasText: "Child of item 2" });
  const start = await point(row("3"));
  const end = await point(child, "bottom");
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 8 });
  const root = row("2");
  await expect(root).toHaveClass(/drop-after/);
  const boundary = await root.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return rect.top + parseFloat(getComputedStyle(element, "::after").top);
  });
  const box = await child.boundingBox();
  if (!box) throw new Error("Missing child geometry");
  expect(Math.abs(boundary - (box.y + box.height))).toBeLessThanOrEqual(3);
  await page.mouse.up();
  await expect.poll(() => order(page, "sessions")).toEqual(["1", "2", "3"]);
  expect(await sessionLabels(page)).toEqual(["Item 1", "Item 2", "Child of item 2", "Item 3", "Unpinned session"]);
});

test("a click and keyboard menu moves remain available; Escape and outside drops cancel", async ({ page }) => {
  const fixture = await open(page);
  const first = page.locator('[data-reorder-id="1"]');
  const third = page.locator('[data-reorder-id="3"]');
  await third.click({ position: { x: 40, y: 15 } });
  await expect(page).toHaveURL((url) => url.searchParams.get("project") === "3");
  await fixture.showRows();
  await expect(third).toHaveAttribute("aria-current", "true");
  await first.locator(".ui-nav-row-action").focus();
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "Move down", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect.poll(() => order(page)).toEqual(["2", "1", "3"]);
  await page.keyboard.press("Escape");
  const start = await point(first);
  const end = await point(page.locator('[data-reorder-id="2"]'), "top");
  for (const cancel of ["escape", "outside"]) {
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(end.x, end.y, { steps: 6 });
    await expect(page.locator(".list-drag-preview")).toBeVisible();
    if (cancel === "escape") await page.keyboard.press("Escape");
    else await page.mouse.move(end.x, 0);
    await page.mouse.up();
    await expect(page.locator(".list-drag-preview")).toHaveCount(0);
    expect(await order(page)).toEqual(["2", "1", "3"]);
  }
});

test("edge autoscroll reaches a hidden final row and keeps the insertion target current", async ({ page }) => {
  await open(page, "?long");
  const start = await point(page.locator('[data-reorder-id="1"]'));
  const body = page.locator(projectBody);
  const rect = await body.boundingBox();
  if (!rect) throw new Error("Missing list geometry");
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x, rect.y + rect.height - 2, { steps: 6 });
  await expect.poll(() => body.evaluate((element) => element.scrollTop + element.clientHeight >= element.scrollHeight - 2)).toBe(true);
  await page.mouse.up();
  await expect.poll(async () => (await order(page)).at(-1)).toBe("1");
});

test("wheel scrolling keeps the insertion marker aligned with the eventual drop", async ({ page }) => {
  await open(page, "?long");
  const body = page.locator(projectBody);
  const start = await point(page.locator('[data-reorder-id="1"]'));
  const end = await point(page.locator('[data-reorder-id="3"]'), "top");
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 6 });
  const marker = page.locator("[data-reorder-id].drop-before");
  await expect(marker).toHaveAttribute("data-reorder-id", "3");
  await body.evaluate((element) => { element.addEventListener("scrollend", () => { element.setAttribute("data-wheel-settled", "true"); }, { once: true }); });
  await page.mouse.wheel(0, 180);
  await expect(body).toHaveAttribute("data-wheel-settled", "true");
  expect(await body.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  await expect(marker).not.toHaveAttribute("data-reorder-id", "3");
  const neighborId = await marker.getAttribute("data-reorder-id");
  const markerBox = await marker.boundingBox();
  const bodyBox = await body.boundingBox();
  if (!markerBox || !bodyBox) throw new Error("Missing drop marker geometry");
  expect(markerBox.y).toBeGreaterThanOrEqual(bodyBox.y);
  expect(markerBox.y).toBeLessThan(bodyBox.y + bodyBox.height);
  await page.mouse.up();
  await expect.poll(async () => {
    const ids = await order(page);
    return ids[ids.indexOf("1") + 1];
  }).toBe(neighborId);
  await expect(page.locator(".list-drag-preview")).toHaveCount(0);
  await expect(page.locator("[data-reorder-id].drop-before")).toHaveCount(0);
});

test("the preview retains scoped theme styles and long-label geometry outside containment", async ({ page }) => {
  await open(page, "", '[data-ui-context="projects"] .ui-nav-row-label { color: rgb(20, 50, 80); }');
  await expect(page.locator(rows).first().locator(".ui-nav-row-label")).toHaveCSS("color", "rgb(20, 50, 80)");
  const start = await point(page.locator('[data-reorder-id="3"]'));
  const end = await point(page.locator('[data-reorder-id="1"]'), "top");
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 6 });
  const preview = page.locator(".list-drag-preview");
  await expect(preview).toBeVisible();
  await expect(preview.locator(".ui-nav-row-label")).toHaveCSS("color", "rgb(20, 50, 80)");
  const geometry = await preview.evaluate((element) => {
    const label = element.querySelector(".ui-nav-row-label");
    const rect = element.getBoundingClientRect();
    return { top: rect.top, width: rect.width, labelRight: label?.getBoundingClientRect().right, right: rect.right, scrollWidth: element.scrollWidth, clientWidth: element.clientWidth };
  });
  const source = await page.locator('[data-reorder-id="3"]').boundingBox();
  if (!source) throw new Error("Missing source row");
  // Allow subpixel rounding between pointer coordinates and rendered geometry.
  expect(Math.abs(geometry.top - (end.y - source.height / 2))).toBeLessThanOrEqual(1);
  expect(geometry.labelRight).toBeLessThanOrEqual(geometry.right);
  // The opaque top-layer preview must not cover the full landing line.
  const target = await page.locator('[data-reorder-id="1"]').boundingBox();
  const previewBox = await preview.boundingBox();
  if (!target || !previewBox) throw new Error("Missing drag feedback geometry");
  expect(previewBox.x).toBeGreaterThan(target.x + 4);
  expect(previewBox.x + previewBox.width).toBeLessThan(target.x + target.width - 4);
  await expect(page.locator('[data-reorder-id="1"]')).toHaveClass(/drop-before/);
  expect(geometry.scrollWidth).toBeLessThanOrEqual(geometry.clientWidth);
  const screenshot = test.info().outputPath("navigation-drag.png");
  await page.screenshot({ path: screenshot });
  await test.info().attach("navigation-drag", { path: screenshot, contentType: "image/png" });
  await page.mouse.up();
});

test("native touch swipes scroll; holding then dragging reorders and releases scroll ownership", async ({ page, context, browserName, isMobile }) => {
  test.skip(browserName !== "chromium" || !isMobile, "Native touch injection uses Chromium CDP in the touch profile.");
  await open(page, "?long");
  const client = await context.newCDPSession(page);
  const body = page.locator(projectBody);
  const touch = async (type: "touchStart" | "touchMove" | "touchEnd", x: number, y: number) => {
    await client.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y, id: 1 }] });
  };
  const swipe = async () => {
    const box = await body.boundingBox();
    if (box === null) throw new Error("Missing scroll geometry");
    const x = box.x + 55;
    const start = box.y + box.height * 0.8;
    const end = box.y + box.height * 0.2;
    await touch("touchStart", x, start);
    for (let step = 1; step <= 8; step++) await touch("touchMove", x, start + (end - start) * step / 8);
    await touch("touchEnd", x, end);
    await expect.poll(() => body.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
    await expect(page.locator(".list-drag-preview")).toHaveCount(0);
  };
  await swipe();
  // A fresh page avoids inheriting native inertial scrolling into the next gesture.
  await open(page, "?long");
  const start = await point(page.locator('[data-reorder-id="3"]'));
  const end = await point(page.locator('[data-reorder-id="1"]'), "top");
  await touch("touchStart", start.x, start.y);
  // Small finger drift activates implicit capture on the touched descendant
  // without crossing the scroll-intent threshold. Lifting transfers capture to the row.
  await touch("touchMove", start.x, start.y + 2);
  await expect(page.locator(".list-drag-preview")).toBeVisible();
  await touch("touchMove", end.x, end.y);
  await touch("touchEnd", end.x, end.y);
  await expect.poll(async () => (await order(page))[0]).toBe("3");
  await expect(page.locator(".list-drag-preview")).toHaveCount(0);
  await expect(page.locator('[data-reorder-id="1"]')).toHaveAttribute("aria-current", "true");
  await swipe();
});

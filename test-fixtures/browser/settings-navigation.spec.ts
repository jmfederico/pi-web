import { expect, test, type Locator, type Page } from "@playwright/test";
import type { SettingsSection } from "../../src/client/src/settingsRoute";
import { serveSidebarManifest } from "./sidebar-app.fixture";

const labels: Record<SettingsSection, string> = {
  general: "Appearance",
  language: "Language and region",
  chat: "Chat",
  shortcuts: "Keyboard shortcuts",
  files: "Files and folders",
  sessiond: "Agent permissions",
  packages: "Packages",
  network: "Network",
  mcp: "MCP",
};

const saveNetwork = { name: "Save network settings", exact: true };

async function selectSection(settings: Locator, section: SettingsSection, isMobile: boolean) {
  if (isMobile) {
    const selector = settings.locator("select#settings-section");
    await selector.selectOption({ label: labels[section] });
    await expect(selector).toHaveValue(section);
  } else {
    const button = settings.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: labels[section], exact: true });
    await button.click();
    await expect(button).toHaveAttribute("aria-current", "page");
  }
}

async function isolateRequests(page: Page) {
  // Theme reads are the only HTTP requests not supplied through the fixture's
  // public API objects. Reject unexpected traffic rather than hitting a server.
  await page.route("**/api/**", async (route) => {
    if (new URL(route.request().url()).pathname === "/api/themes") {
      await route.fulfill({ json: { themes: [], themePairs: [] } });
    } else if (new URL(route.request().url()).pathname === "/api/theme") {
      await route.fulfill({ json: { catalog: { themes: [], themePairs: [] }, stylesheets: [] } });
    } else {
      throw new Error(`Unexpected fixture API request: ${route.request().url()}`);
    }
  });
}

async function openSettings(page: Page, query = "") {
  await isolateRequests(page);
  await page.goto(`/settings-navigation.html${query}`);
  await page.getByRole("button", { name: "Open settings" }).click();
  await expect(page.locator("body")).toHaveAttribute("data-opened", "true");
  const modal = page.getByRole("dialog", { name: "PI WEB settings", exact: true });
  await expect(modal).toBeVisible();
  // ModalSurface projects the controls into a slot; the host contains them in the DOM.
  const settings = page.locator("settings-dialog");
  const content = settings.locator(".settings-content");
  await expect.poll(() => content.evaluate((element) => element.scrollTop)).toBe(0);
  return { settings, modal, content };
}

async function expectRevealed(content: Locator, group: Locator, control: Locator, focusTarget = control) {
  // No click, focus(), wheel, or scrollIntoView before these assertions: only
  // production navigation may bring the offscreen destination into view.
  await expect(focusTarget).toBeFocused();
  await expect(control).toBeInViewport({ ratio: 1 });
  expect(await content.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  const viewport = await content.boundingBox();
  const target = await group.boundingBox();
  const selector = await control.boundingBox();
  if (!viewport || !target || !selector) throw new Error("Missing Settings target geometry");
  // The destination heading and control must be inside the actual scrollport,
  // not merely inside the browser viewport behind fixed Settings chrome.
  expect(target.y).toBeGreaterThanOrEqual(viewport.y - 1);
  expect(selector.y + selector.height).toBeLessThanOrEqual(viewport.y + viewport.height + 1);
  expect(selector.x).toBeGreaterThanOrEqual(viewport.x - 1);
  expect(selector.x + selector.width).toBeLessThanOrEqual(viewport.x + viewport.width + 1);
}

test("find available packages and manage a package with multiple plugins", async ({ page }) => {
  const { settings } = await openSettings(page, "?settings=packages&packageInventory");
  await page.evaluate(() => window.settingsNavigationFixture.releaseConfig());
  const search = settings.getByRole("searchbox");
  await search.fill("workflows");
  await expect(settings.locator("summary strong")).toHaveText("Workflows");
  await search.clear();
  const filter = settings.getByRole("combobox", { name: "Filter packages" });
  await filter.selectOption("available");
  await expect(settings.getByRole("button", { name: "Install Relays" })).toBeVisible();
  await expect(settings.getByRole("checkbox")).toHaveCount(0);
  await filter.selectOption("plugins");
  await settings.getByRole("button", { name: /1 of 2/ }).press("Enter");
  await expect(settings.getByRole("checkbox", { name: "Enable alpha" })).toBeChecked();
  await expect(settings.getByRole("checkbox", { name: "Enable beta" })).not.toBeChecked();
  await expect(settings.getByRole("checkbox", { name: "Enable alpha" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(settings.getByRole("checkbox", { name: "Enable beta" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(search).toBeVisible();
  await expect(settings.getByRole("checkbox", { name: "Enable alpha" })).toBeHidden();
});

test("manage a Pi package and its plugin on the same settings page", async ({ page }) => {
  // The old plugin URL still opens the merged page.
  const { content, settings } = await openSettings(page, "?settings=plugins&packageInventory");
  await page.evaluate(() => window.settingsNavigationFixture.releaseConfig());
  await expect(settings.getByRole("heading", { name: "Packages", exact: true })).toBeVisible();
  await settings.getByRole("button", { name: "+ Install" }).click();
  await expect(settings.locator("#package-source")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(settings.locator("#package-source")).toBeHidden();
  const update = settings.getByRole("button", { name: "Update tools", exact: true });
  const manual = settings.getByRole("button", { name: "Update pi-only", exact: true });
  await expect(update).toBeHidden();
  await expect(page.locator("body")).not.toHaveAttribute("data-checked-packages");
  await settings.getByRole("button", { name: "Check for updates" }).click();
  await expect(page.locator("body")).toHaveAttribute("data-checked-packages", "local");
  await expect(update).toBeVisible();
  await expect(update).toBeEnabled();
  await expect(manual).toBeHidden();
  await settings.locator('summary[aria-label="Manage package pi-only"]').click();
  await expect(manual).toBeVisible();
  await expect(manual).toBeEnabled();
  const packaged = settings.getByRole("group", { name: "PI WEB plugins provided by tools" });
  const toggle = packaged.getByRole("checkbox", { name: "Enable fixture-tools-web" });
  await expect(toggle).toBeChecked();
  await expect(settings.getByRole("region", { name: "Other PI WEB plugins" }).getByRole("checkbox", { name: "Enable fixture-standalone" })).toBeEnabled();
  await toggle.click();
  await expect(page.locator("body")).toHaveAttribute("data-save", "pending");
  await expect(toggle).toBeDisabled();
  await page.evaluate(() => window.settingsNavigationFixture.releaseSave());
  await expect(toggle).not.toBeChecked();
  await expect(toggle).toBeEnabled();
  expect(await page.evaluate(() => window.settingsNavigationFixture.configUpdates())).toEqual([
    { set: { plugins: { "fixture-tools-web": { enabled: false } } } },
  ]);
  // Package details must fit even with a long installed path.
  await settings.locator('summary[aria-label="Manage package tools"]').click();
  expect(await content.evaluate((element) => element.scrollWidth)).toBeLessThanOrEqual(await content.evaluate((element) => element.clientWidth));
});

test("the key that focuses chat cannot type into the draft before release", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await isolateRequests(page);
  await serveSidebarManifest(page, () => false);
  await page.route(/\/api\/machines\/local\/navigation\/projects(?:\/project\/workspaces\/workspace\/session-pins)?$/u,
    (route) => route.fulfill({ json: { ids: [], revision: 0 } }));
  await page.goto("/settings-navigation.html?notices&chat");
  await expect(page.locator("body")).toHaveAttribute("data-ready", "true");
  const input = page.locator("prompt-editor .cm-content");
  await input.click();
  await page.keyboard.type("draft");
  await page.keyboard.down("Escape");
  await expect(page.locator('#rows-sessions [aria-current="true"]').filter({ hasText: "Current chat" })).toBeFocused();
  await page.keyboard.down("Escape");
  await page.keyboard.up("Escape");
  await expect(input).not.toBeFocused();
  await page.keyboard.press("Escape");
  await expect(input).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(input).not.toBeFocused();
  await page.keyboard.press("w");
  await page.keyboard.down(".");
  await expect(input).toBeFocused();
  await expect(input).toHaveText("draft");
  await page.keyboard.down("."); // OS auto-repeat after the focus change
  await page.keyboard.up(".");
  await page.keyboard.press("."); // a fresh press is ordinary text
  await expect(input).toHaveText("draft.");
});

test("palette and settings shortcuts move focus without consuming search text", async ({ page }) => {
  await isolateRequests(page);
  await page.goto("/settings-navigation.html?notices");
  await expect(page.locator("body")).toHaveAttribute("data-ready", "true");
  await page.keyboard.press("Meta+k");
  const search = page.locator("action-palette input");
  await expect(search).toBeFocused();
  await page.keyboard.type("w,");
  await expect(search).toHaveValue("w,");
  await page.keyboard.press("Escape");
  await expect(search).toBeHidden();
  await page.keyboard.press("w");
  await page.keyboard.press(",");
  await expect(page.getByRole("dialog", { name: "PI WEB settings", exact: true })).toBeVisible();
});

test("shortcut hints stay in view without moving focus and open keyboard settings", async ({ page }) => {
  await isolateRequests(page);
  await page.goto("/settings-navigation.html?notices");
  await expect(page.locator("body")).toHaveAttribute("data-ready", "true");
  const trigger = page.locator("fixture-notices-app button:visible").first();
  await trigger.focus();
  await page.keyboard.press("w");
  const choices = page.locator("shortcut-hints ul");
  await expect(choices).toBeInViewport({ ratio: 1 });
  await expect(choices).toContainText("Keyboard shortcuts");
  const badge = page.locator('shortcut-hint[action="core:actions.show"] kbd:visible').first();
  await expect(badge).toHaveText(/^(Ctrl|⌘)\+K$/);
  await expect(badge).toBeInViewport({ ratio: 1 });
  await expect(trigger).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(choices).toBeHidden();
  await expect(badge).toBeHidden();
  await expect(trigger).toBeFocused();
  await page.keyboard.press("w");
  await page.keyboard.press("Shift+Slash");
  const leader = page.getByRole("textbox", { name: "Leader key", exact: true });
  await expect(leader).toHaveValue("w");
  await expect(choices).toBeHidden();
  await page.getByRole("button", { name: "Record shortcut for Leader key" }).click();
  await expect(leader).toBeFocused();
  await page.keyboard.down("g");
  await page.keyboard.down("g");
  await page.keyboard.up("g");
  await expect(leader).toHaveValue("g");
  await page.getByRole("button", { name: "Apply leader key" }).click();
  await expect(page.locator("body")).toHaveAttribute("data-save", "pending");
  await page.evaluate(() => window.settingsNavigationFixture.releaseSave());
  await expect(page.locator("body")).toHaveAttribute("data-save", "complete");
  await page.keyboard.press("Escape");
  await expect(leader).toBeHidden();
  await page.keyboard.press("w");
  await expect(choices).toBeHidden();
  await page.keyboard.press("g");
  await expect(choices).toBeVisible();
  await expect(badge).toHaveText(/^(Ctrl|⌘)\+K$/);
  await page.keyboard.press(",");
  await expect(page.locator("settings-dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+k");
  await expect(page.locator("action-palette input")).toBeFocused();
});

test("overflowing shortcut hints scroll without cancelling navigation", async ({ page }) => {
  await isolateRequests(page);
  await page.setViewportSize({ width: 360, height: 260 });
  await page.goto("/settings-navigation.html?notices");
  await expect(page.locator("body")).toHaveAttribute("data-ready", "true");
  await page.keyboard.press("w");
  const panel = page.locator("shortcut-hints section");
  await panel.hover();
  await page.mouse.down();
  await page.mouse.up();
  await page.mouse.wheel(0, 150);
  await expect.poll(() => panel.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  await page.keyboard.press(",");
  await expect(page.locator("settings-dialog")).toBeVisible();
});

test("keyboard hints and the overview can be turned off independently without disabling shortcuts", async ({ page }) => {
  await isolateRequests(page);
  await page.goto("/settings-navigation.html?notices");
  await expect(page.locator("body")).toHaveAttribute("data-ready", "true");
  await page.evaluate(() => window.settingsNavigationFixture.releaseSave());
  const panel = page.locator("shortcut-hints ul");
  const badges = page.locator("shortcut-hint kbd:visible");
  const toggle = async (name: string, checked: boolean) => {
    await page.keyboard.press("w");
    await page.keyboard.press("Shift+Slash");
    const checkbox = page.getByRole("checkbox", { name });
    await checkbox.setChecked(checked);
    await expect(checkbox).toBeEnabled();
    await expect(checkbox).toBeChecked({ checked });
    await page.keyboard.press("Escape");
    await expect(checkbox).toBeHidden();
    await page.keyboard.press("w");
  };
  await toggle("Show the shortcut panel", false);
  await expect(badges.first()).toBeVisible();
  await expect(panel).toBeHidden();
  await page.keyboard.press("Escape");
  await toggle("Show shortcuts on controls", false);
  await expect(badges).toHaveCount(0);
  await expect(panel).toBeHidden();
  await page.keyboard.press(",");
  await expect(page.locator("settings-dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await toggle("Show the shortcut panel", true);
  await expect(panel).toBeVisible();
  await expect(badges).toHaveCount(0);
});

test("collapsed sidebars have no resize target and reopen with their chevrons", async ({ page, hasTouch }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await isolateRequests(page);
  await page.goto("/settings-navigation.html?notices");
  await expect(page.locator("body")).toHaveAttribute("data-ready", "true");

  for (const side of ["navigation", "workspace"] as const) {
    const handle = page.getByRole("separator", { name: `Resize ${side} panel` });
    const collapse = page.getByRole("button", { name: `Collapse ${side} panel` });
    const expand = page.getByRole("button", { name: `Expand ${side} panel` });
    await expect(handle).toBeVisible();
    await collapse.click();
    await expect(expand).toBeVisible();

    const edge = await page.locator(`app-panel-edge-control[side="${side}"]`).boundingBox();
    if (edge === null) throw new Error(`Missing collapsed ${side} edge`);
    // Aim just inside the viewport, where the invisible resize target used to extend.
    const inward = side === "navigation" ? 1 : -1;
    const x = edge.x + edge.width / 2 + 3 * inward;
    const y = edge.y + edge.height / 2;
    if (hasTouch) await page.touchscreen.tap(x, y);
    else {
      await page.mouse.click(x, y);
      await expect(expand).toBeVisible();
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + 80 * inward, y, { steps: 4 });
      await page.mouse.up();
    }
    await expect(expand).toBeVisible();
    await expect(handle).toHaveCount(0);

    if (hasTouch) await expand.tap();
    else await expand.click();
    await expect(collapse).toBeVisible();
    await expect(handle).toBeVisible();
  }
});

test("routes the gateway warning through existing Notices without a session or workspace", async ({ page }, testInfo) => {
  await isolateRequests(page);
  const sockets: string[] = [];
  page.on("websocket", (socket) => { sockets.push(socket.url()); });
  await page.goto("/settings-navigation.html?notices");
  await expect(page.locator("body")).toHaveAttribute("data-ready", "true");
  expect(await page.evaluate(() => window.settingsNavigationFixture.selection())).toEqual({ session: undefined, workspace: undefined });
  await expect(page.locator("[data-host-access-notice]")).toHaveCount(0);

  const noticesNavigation = page.getByRole("button", { name: /^Notices\b/ });
  await expect(noticesNavigation).toBeVisible();
  await expect(noticesNavigation).toHaveAccessibleName(/1/);
  await noticesNavigation.click();
  await expect(noticesNavigation).toHaveAttribute("aria-pressed", "true");
  const notice = page.locator('session-notices-panel [data-notice-id="gateway-host-access"]');
  await expect(notice).toBeVisible();
  await expect(notice).toHaveCount(1);
  await expect(notice.locator(".session-warning-dismiss")).toHaveCount(0);
  const action = notice.getByRole("button", { name: "Open Network settings", exact: true });
  await expect(action).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: testInfo.outputPath("gateway-notices.png") });
  await action.click();
  const modal = page.getByRole("dialog", { name: "PI WEB settings", exact: true });
  await expect(modal).toBeVisible();
  await expect(page).toHaveURL(/[?&]settings=network\b/);
  const selector = page.locator('[data-settings-target="host-access"]').getByRole("combobox");
  await expect(selector).toBeFocused();
  await expect(selector).toBeInViewport({ ratio: 1 });
  // Opening the destination cannot acknowledge/dismiss the underlying condition.
  await expect(notice).toHaveCount(1);
  await expect(page.locator("settings-general-panel [data-host-access-notice]")).toHaveCount(0);
  await page.getByRole("button", { name: "Close settings" }).click();
  await expect(action).toBeFocused();
  await expect(notice).toBeVisible();

  await action.click();
  await expect(selector).toBeFocused();
  await selector.selectOption("restricted");
  await expect(page.locator("#host-access-list")).toHaveValue("fixture.local");
  await expect(notice).toHaveCount(1);
  await page.getByRole("button", saveNetwork).click();
  await expect(page.locator("body")).toHaveAttribute("data-save", "pending");
  await page.evaluate(() => window.settingsNavigationFixture.releaseSave());
  await expect(page.locator("body")).toHaveAttribute("data-save", "complete");
  await page.getByRole("button", { name: "Close settings" }).click();
  await expect(notice).toBeVisible();
  // Saving a restricted policy does not imply that the running gateway enforces it.
  await expect(notice.locator(".session-warning-message")).toContainText(/restart/i);
  await notice.getByRole("button", { name: "Restart web service", exact: true }).click();
  const restart = page.locator("restart-dialog");
  await expect(restart.getByRole("dialog", { name: "Restart PI WEB", exact: true })).toBeVisible();
  await expect(restart.getByRole("radio", { name: "Web service", exact: true })).toBeChecked();
  expect(await page.evaluate(() => window.settingsNavigationFixture.terminalLaunches())).toEqual([]);
  await restart.locator("#restart-confirm").click();
  await expect(restart.getByRole("dialog")).toHaveCount(0);
  expect(await page.evaluate(() => window.settingsNavigationFixture.terminalLaunches())).toEqual([
    { command: "pi-web-docker --dev restart-web", title: "Web service" },
  ]);
  // A terminal handoff is not proof that the saved policy is now enforced.
  await expect(notice).toBeVisible();
  await expect(noticesNavigation).toBeVisible();
  expect(sockets).toEqual([]);
});

test("section navigation keeps machine, UI server, browser, and session scopes separate", async ({ page, isMobile }) => {
  const { settings, content } = await openSettings(page, "?settings=general");
  await page.evaluate(() => window.settingsNavigationFixture.releaseConfig());
  const navigation = settings.getByRole("navigation", { name: "Settings sections" });
  const sectionPicker = settings.locator("select#settings-section");
  const machinePicker = settings.getByRole("combobox", { name: "Machine to configure", exact: true });
  if (isMobile) {
    await expect(navigation).toBeHidden();
    await expect(sectionPicker).toBeInViewport({ ratio: 1 });
    await expect(sectionPicker).toHaveValue("general");
  } else {
    await expect(sectionPicker).toBeHidden();
    await expect(navigation.getByRole("button", { name: "Appearance", exact: true })).toHaveAttribute("aria-current", "page");
  }

  await expect(machinePicker).toHaveCount(0);
  const theme = settings.getByRole("combobox", { name: "Theme", exact: true });
  await expect(theme).toHaveCount(1);
  await expect(settings.getByRole("radio", { name: "This browser", exact: true })).toBeChecked();
  await settings.getByRole("radio", { name: "Server default (Fixture Gateway)", exact: true }).check();
  await expect(theme).toHaveCount(1);
  await expect(settings.getByRole("button", { name: "Save server default", exact: true })).toBeVisible();

  await selectSection(settings, "files", isMobile);
  await machinePicker.selectOption("remote");
  const uploadFolder = settings.getByRole("textbox", { name: /^Default upload folder\b/ });
  await expect(uploadFolder).toHaveValue("remote/uploads");
  await expect(settings.getByRole("textbox", { name: "Machine name", exact: true })).toHaveCount(0);
  for (const section of ["sessiond", "packages"] as const) {
    await selectSection(settings, section, isMobile);
    await expect(machinePicker).toHaveValue("remote");
  }

  const uiServer = settings.getByText(/^UI server: Fixture Gateway$/);
  for (const section of ["chat", "shortcuts", "network"] as const) {
    await selectSection(settings, section, isMobile);
    await expect(machinePicker).toHaveCount(0);
    await expect(uiServer).toBeVisible();
  }
  await settings.locator("#host-access").selectOption("restricted");
  const hosts = settings.locator("#host-access-list");
  await hosts.fill("draft.example.test");
  await settings.getByRole("button", saveNetwork).scrollIntoViewIfNeeded();
  await expect.poll(() => content.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  await selectSection(settings, "files", isMobile);
  await expect.poll(() => content.evaluate((element) => element.scrollTop)).toBe(0);
  await expect(uploadFolder).toBeInViewport({ ratio: 1 });
  await expect(uploadFolder).toHaveValue("remote/uploads");
  await expect(machinePicker).toHaveValue("remote");
  await selectSection(settings, "network", isMobile);
  await expect(hosts).toHaveValue("draft.example.test");

  await selectSection(settings, "mcp", isMobile);
  await expect(machinePicker).toHaveCount(0);
  await expect(settings.getByLabel("MCP session context")).toContainText("Fixture Gateway");
  await expect(settings.getByRole("heading", { name: "Fixture session server", exact: true })).toBeVisible();
  await selectSection(settings, "language", isMobile);
  await expect(machinePicker).toHaveCount(0);
  await expect(settings.locator("settings-localization-panel")).toBeVisible();
  await expect(theme).toHaveCount(0);
  expect(await page.evaluate(() => window.settingsNavigationFixture.configUpdates())).toEqual([]);
});

test("renames the remote installation from its machine menu without changing the alias or selection", async ({ page }) => {
  await isolateRequests(page);
  await page.goto("/settings-navigation.html?machineDetails=remote");
  await expect(page.locator("body")).toHaveAttribute("data-ready", "true");
  const switcher = page.getByRole("button", { name: /Machine: Fixture Gateway.*Switch machine/ });
  const mobileOpener = page.getByRole("button", { name: /Machine: Fixture Gateway.*Open machine selection/ });
  await expect(switcher.or(mobileOpener)).toBeVisible();
  const mobile = await mobileOpener.isVisible();
  const menu = page.locator(mobile ? "machine-list" : "app-sidebar-header machine-switcher");
  const actions = menu.getByRole("button", { name: "Actions for Fixture Remote", exact: true });
  const openDetails = async () => {
    if (!await actions.isVisible()) await (mobile ? mobileOpener : switcher).click();
    await actions.click();
    await expect(menu.getByRole("button", { name: "Edit display name", exact: true })).toBeVisible();
    await menu.getByRole("button", { name: "Details", exact: true }).click();
  };
  await openDetails();
  const details = page.locator("machine-details-dialog");
  await expect(page.getByRole("dialog", { name: "Machine details: Fixture Remote" })).toBeVisible();
  await expect(details.getByText("Fixture Remote", { exact: true })).toBeVisible();
  const name = details.getByRole("textbox", { name: "Machine name", exact: true });
  await expect(name).toHaveValue("Remote installation");
  await expect(name).toBeInViewport({ ratio: 1 });
  await name.fill(" Build lab ");
  await details.getByRole("button", { name: "Save name", exact: true }).click();
  await expect(details).toHaveCount(0);
  await expect(mobile ? actions : switcher).toBeFocused();
  expect(await page.evaluate(() => window.settingsNavigationFixture.configUpdates())).toEqual([{ set: { installationName: "Build lab" } }]);
  expect(await page.evaluate(() => window.settingsNavigationFixture.machineIdentityReads())).toEqual(["remote"]);
  await openDetails();
  await expect(name).toHaveValue("Build lab");
  await details.getByRole("button", { name: "Reset saved override for /installationName" }).click();
  await expect(details).toHaveCount(0);
  expect(await page.evaluate(() => window.settingsNavigationFixture.configUpdates().at(-1))).toEqual({ unset: ["/installationName"] });
  await openDetails();
  await expect(name).toHaveValue("");
});

test("opens details directly for one machine and prevents edits to an enforced name", async ({ page }) => {
  await isolateRequests(page);
  await page.goto("/settings-navigation.html?machineDetails=locked");
  const opener = page.getByRole("button", { name: "Machine details: Fixture Gateway" });
  await opener.click();
  const details = page.locator("machine-details-dialog");
  const name = details.getByRole("textbox", { name: "Machine name", exact: true });
  await expect(name).toHaveValue("Enforced name");
  await expect(name).toBeDisabled();
  await expect(details.getByText(/PI_WEB_INSTALLATION_NAME/)).toBeVisible();
  await expect(details.getByRole("button", { name: "Reset saved override for /installationName" })).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(opener).toBeFocused();
  expect(await page.evaluate(() => window.settingsNavigationFixture.configUpdates())).toEqual([]);

  await page.getByRole("button", { name: "Show Actions", exact: true }).click();
  await page.locator("action-palette input").fill("Machine Details");
  await page.keyboard.press("Enter");
  await expect(name).toHaveValue("Enforced name");
});

test("keeps shortcut config provenance aligned with the configuration details", async ({ page }) => {
  const { settings } = await openSettings(page, "?settings=shortcuts");
  await page.evaluate(() => window.settingsNavigationFixture.releaseConfig());
  const source = settings.getByText("Saved in the config file", { exact: true });
  await source.scrollIntoViewIfNeeded();
  const heading = await settings.getByRole("heading", { name: "Configuration details", exact: true }).boundingBox();
  const label = await source.boundingBox();
  if (heading === null || label === null) throw new Error("Missing shortcut settings geometry");
  expect(label.x).toBeCloseTo(heading.x, 0);
});

test("keeps the direct gateway restart warning and action reachable inside Settings", async ({ page }, testInfo) => {
  await openSettings(page, "?locked");
  await page.evaluate(() => window.settingsNavigationFixture.releaseConfig());
  const action = page.locator("settings-general-panel settings-restart-action");
  await action.scrollIntoViewIfNeeded();
  const warning = action.locator("#restart-warning");
  const button = action.getByRole("button", { name: "Restart web/API", exact: true });
  await expect(warning).toBeInViewport({ ratio: 1 });
  await expect(button).toBeInViewport({ ratio: 1 });
  const content = await page.locator("settings-dialog .settings-content").boundingBox();
  const bounds = await action.boundingBox();
  if (!content || !bounds) throw new Error("Missing restart action geometry");
  expect(bounds.x).toBeGreaterThanOrEqual(content.x);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(content.x + content.width);
  await page.screenshot({ path: testInfo.outputPath("settings-direct-restart.png") });
  await button.click();
  expect(await page.evaluate(() => window.settingsNavigationFixture.restartTargets())).toEqual([{ machineId: "local", services: "web" }]);
  await expect(page.getByRole("dialog", { name: "Restart PI WEB", exact: true })).toHaveCount(0);
});

test("reveals hostname policy after delayed config without stealing focus on rerender or save", async ({ page }, testInfo) => {
  const { content } = await openSettings(page);
  const group = page.locator('[data-settings-target="host-access"]');
  const selector = group.getByRole("combobox");
  await expect(group).toHaveCount(0);
  await page.evaluate(() => window.settingsNavigationFixture.releaseConfig());
  await expectRevealed(content, group, selector);
  await page.screenshot({ path: testInfo.outputPath("host-access-revealed.png") });

  // A real edit and form submit cause panel and dialog updates. Keep another
  // enabled control focused while the asynchronous save is pending and completes.
  const port = page.getByRole("textbox", { name: /^Port\b/ });
  await port.fill("9001");
  await expect(port).toBeFocused();
  const scrollAfterEdit = await content.evaluate((element) => element.scrollTop);
  await page.evaluate(() => window.settingsNavigationFixture.rerender());
  await expect(port).toBeFocused();
  expect(await content.evaluate((element) => element.scrollTop)).toBe(scrollAfterEdit);
  await port.press("Enter");
  await expect(page.locator("body")).toHaveAttribute("data-save", "pending");
  await expect(port).toBeFocused();
  await page.evaluate(() => window.settingsNavigationFixture.releaseSave());
  await expect(page.locator("body")).toHaveAttribute("data-saved-port", "9001");
  await expect(port).toBeFocused();
  await expect(port).toHaveValue("9001");
});

test("keeps the hostname editor and save action reachable when changing policy", async ({ page }, testInfo) => {
  await openSettings(page);
  await page.evaluate(() => window.settingsNavigationFixture.releaseConfig());
  const policy = page.locator("#host-access");
  const hosts = page.locator("#host-access-list");
  await expect(hosts).toHaveCount(0);
  await policy.selectOption("restricted");
  await expect(hosts).toHaveValue("fixture.local");
  await hosts.fill("pi.example.com\n.example.org");
  await expect(hosts).toBeFocused();
  await expect(hosts).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: testInfo.outputPath("restricted-hostnames.png") });
  await policy.selectOption("any");
  await expect(hosts).toHaveCount(0);
  await page.getByRole("button", saveNetwork).click();
  await expect(page.locator("body")).toHaveAttribute("data-save", "pending");
  await page.evaluate(() => window.settingsNavigationFixture.releaseSave());
  await expect(policy).toHaveValue("any");
  await page.screenshot({ path: testInfo.outputPath("any-hostname.png") });
});

test("confirms a hostname lockout without losing the draft or closing Settings", async ({ page }, testInfo) => {
  const { modal } = await openSettings(page, "?hostname=pi.example.test");
  await page.evaluate(() => window.settingsNavigationFixture.releaseConfig());
  const policy = page.locator("#host-access");
  const hosts = page.locator("#host-access-list");
  const save = page.getByRole("button", saveNetwork);
  const confirmation = page.locator("settings-dialog confirmation-dialog");
  const prompt = confirmation.getByRole("dialog");
  const draft = "other.example.test\n.trusted.test";
  await policy.selectOption("restricted");
  await hosts.fill(draft);

  for (const dismiss of ["cancel", "escape"]) {
    await save.click();
    await expect(prompt).toBeVisible();
    await expect(confirmation.locator("#confirmation-cancel")).toBeFocused();
    expect(await page.evaluate(() => window.settingsNavigationFixture.configUpdates())).toEqual([]);
    if (dismiss === "cancel") await confirmation.locator("#confirmation-cancel").click();
    else await page.keyboard.press("Escape");
    await expect(prompt).toHaveCount(0);
    await expect(modal).toBeVisible();
    await expect(save).toBeFocused();
    await expect(policy).toHaveValue("restricted");
    await expect(hosts).toHaveValue(draft);
    expect(await page.evaluate(() => window.settingsNavigationFixture.configUpdates())).toEqual([]);
  }

  await save.click();
  await expect(prompt).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("host-access-confirmation.png") });
  await confirmation.locator("#confirmation-confirm").click();
  await expect(prompt).toHaveCount(0);
  await expect(page.locator("body")).toHaveAttribute("data-save", "pending");
  const updates = await page.evaluate(() => window.settingsNavigationFixture.configUpdates());
  expect(updates).toHaveLength(1);
  expect(updates[0]?.set?.hostAccess).toEqual({ mode: "restricted", hosts: ["other.example.test", ".trusted.test"] });
  await page.evaluate(() => window.settingsNavigationFixture.releaseSave());
  await expect(page.locator("body")).toHaveAttribute("data-save", "complete");
  await expect(modal).toBeVisible();
  await expect(hosts).toHaveValue(draft);
  expect(await page.evaluate(() => window.settingsNavigationFixture.configUpdates())).toEqual(updates);
});

test("saves without confirmation when the policy allows the current hostname", async ({ page }) => {
  await openSettings(page, "?hostname=pi.example.test");
  await page.evaluate(() => window.settingsNavigationFixture.releaseConfig());
  await page.locator("#host-access").selectOption("restricted");
  await page.locator("#host-access-list").fill(".example.test");
  await page.getByRole("button", saveNetwork).click();
  await expect(page.locator("body")).toHaveAttribute("data-save", "pending");
  await expect(page.locator("confirmation-dialog").getByRole("dialog")).toHaveCount(0);
  const updates = await page.evaluate(() => window.settingsNavigationFixture.configUpdates());
  expect(updates).toHaveLength(1);
  expect(updates[0]?.set?.hostAccess).toEqual({ mode: "restricted", hosts: [".example.test"] });
  await page.evaluate(() => window.settingsNavigationFixture.releaseSave());
  await expect(page.locator("body")).toHaveAttribute("data-save", "complete");
});

test("reveals an arbitrary named destination inside a slotted panel shadow root", async ({ page }) => {
  const { content } = await openSettings(page, "?target=fixture-preference");
  const group = page.getByRole("group", { name: "Fixture preference", exact: true });
  await expect(group).toHaveCount(0);
  await page.evaluate(() => window.settingsNavigationFixture.releaseConfig());
  const selector = group.getByRole("combobox", { name: "Fixture preference" });
  await expectRevealed(content, group, selector);
  await selector.selectOption({ label: "Second" });
  await expect(selector).toHaveValue("Second");
});

test("a missing target leaves initial focus and ordinary dialog navigation intact", async ({ page, isMobile }) => {
  const { settings, modal, content } = await openSettings(page, "?target=not-a-setting");
  await expect(modal).toBeFocused();
  await page.evaluate(() => window.settingsNavigationFixture.releaseConfig());
  await expect(page.locator("#host-access")).toHaveCount(1);
  await page.evaluate(() => window.settingsNavigationFixture.rerender());
  await expect(modal).toBeFocused();
  expect(await content.evaluate((element) => element.scrollTop)).toBe(0);
  await selectSection(settings, "shortcuts", isMobile);
  await expect(settings.getByRole("textbox", { name: "Leader key", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(modal).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Open settings" })).toBeFocused();
});

test("a policy-locked hostname selector reveals and focuses its group fallback", async ({ page }) => {
  const { content } = await openSettings(page, "?locked");
  const group = page.locator('[data-settings-target="host-access"]');
  await expect(group).toHaveCount(0);
  await page.evaluate(() => window.settingsNavigationFixture.releaseConfig());
  const selector = group.getByRole("combobox");
  await expect(selector).toBeDisabled();
  // A locked group receives focus, but the heading and actual control are the
  // reveal targets; the group also contains a list and potentially long help.
  await expectRevealed(content, group, selector, group);
  await expect(group).toHaveAttribute("tabindex", "-1");
  // Non-tabstop fallback focus re-enters ModalSurface's tab cycle at its start.
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Close settings" })).toBeFocused();
});

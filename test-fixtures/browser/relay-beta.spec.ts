import { expect, test } from "@playwright/test";

test("browses Relay files newest-first in the workspace panel", async ({ page }) => {
  await page.goto("/relay-beta.html");
  const picker = page.getByRole("combobox", { name: "Relay", exact: true });
  const panel = page.locator("workspace-panel");
  const files = panel.getByRole("combobox", { name: "Relay file" });
  await expect(panel.getByRole("heading", { name: "Follow-up status" })).toBeVisible();
  await expect(picker.locator("option")).toHaveText(["follow-up-with-an-unusually-long-but-valid-relay-name", "draft"]);
  await picker.selectOption("draft");
  await expect(panel.getByRole("heading", { name: "Draft status" })).toBeVisible();
  await picker.selectOption({ index: 0 });
  await expect(panel.getByRole("heading", { name: "Follow-up status" })).toBeVisible();
  await page.getByRole("button", { name: "Save status externally" }).click();
  await expect(panel.getByRole("heading", { name: "Follow-up complete" })).toBeVisible();

  await files.selectOption("log.md");
  await expect(panel.getByRole("heading", { name: "Follow-up log" })).toBeVisible();
  await files.selectOption("notes/checks/summary.txt");
  await expect(panel.getByRole("article", { name: "notes/checks/summary.txt" })).toContainText("# Plain text notes");
  await files.focus();
  await files.selectOption("charter.md");
  await expect(files).toBeFocused();
  await expect(panel.getByRole("heading", { name: "Follow-up charter" })).toBeVisible();
  // Relay documents should span wide panels instead of staying in a narrow centered column.
  await panel.evaluate((element) => { element.style.width = "min(100%, 900px)"; });
  const wideLayout = await panel.evaluate((element) => {
    const content = element.shadowRoot?.querySelector(".panel-content");
    const article = content?.querySelector("article");
    if (!content || !article) return undefined;
    return {
      articleWidth: article.getBoundingClientRect().width,
      contentClientWidth: content.clientWidth,
      contentScrollWidth: content.scrollWidth,
    };
  });
  expect(wideLayout).toBeDefined();
  expect(Math.abs((wideLayout?.articleWidth ?? 0) - (wideLayout?.contentClientWidth ?? 0))).toBeLessThanOrEqual(1);
  expect(wideLayout?.contentScrollWidth ?? Infinity).toBeLessThanOrEqual((wideLayout?.contentClientWidth ?? 0) + 1);
  // A split pane can be narrower than either browser project's viewport.
  await panel.evaluate((element) => {
    element.style.width = "";
    element.style.maxWidth = "280px";
  });
  const controls = [picker, files, panel.getByRole("button", { name: "Refresh" })];
  const [bounds, ...boxes] = await Promise.all([panel, ...controls].map((locator) => locator.boundingBox()));
  const first = boxes[0];
  if (!bounds || !first) throw new Error("Missing Relay panel or picker geometry");
  let right = bounds.x;
  for (const box of boxes) {
    if (!box) throw new Error("Missing Relay control geometry");
    expect(box.y).toBe(first.y);
    expect(box.x).toBeGreaterThanOrEqual(right);
    right = box.x + box.width;
  }
  expect(right).toBeLessThanOrEqual(bounds.x + bounds.width);
  expect(await panel.evaluate((element) => {
    const content = element.shadowRoot?.querySelector(".panel-content");
    return content !== null && content !== undefined && content.scrollWidth <= content.clientWidth;
  })).toBe(true);

  await page.getByRole("button", { name: "Switch workspace" }).click();
  await expect(panel.getByRole("status")).toContainText("No Relays in this workspace");
  await expect(panel.getByRole("heading", { name: "Follow-up charter" })).toHaveCount(0);
});

test("opens the exact Relay from the owning session’s metadata, not its title", async ({ page }) => {
  await page.goto("/relay-beta.html");
  const panel = page.locator("workspace-panel");
  await expect(panel.getByRole("heading", { name: "Follow-up status" })).toBeVisible();
  const link = page.getByRole("button", { name: "Open active Relay" });
  await expect(link).toHaveCount(1);
  await link.click();
  await expect(panel.getByRole("combobox", { name: "Relay", exact: true })).toHaveValue("draft");
  await expect(panel.getByRole("heading", { name: "Draft status" })).toBeVisible();
});

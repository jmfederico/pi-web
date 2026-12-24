import { expect, test, type Page } from "@playwright/test";
import type { PromptEditor } from "../../src/client/src/components/PromptEditor";

type ComposerState = Partial<Pick<PromptEditor, "canSteer" | "defaultStreamingBehavior" | "sending" | "shortcuts">>;

async function setState(page: Page, state: ComposerState): Promise<void> {
  await page.locator("prompt-editor").evaluate(async (element: PromptEditor, state) => {
    Object.assign(element, state);
    await element.updateComplete;
  }, state);
}

test.beforeEach(async ({ page }) => {
  await page.goto("/overlays.html");
  await expect(page.locator("body")).toHaveAttribute("data-ready", "true");
  await page.locator("prompt-editor").evaluate(async (editor: PromptEditor) => {
    editor.status = {
      sessionId: "browser-fixture", isStreaming: false, isCompacting: false, isBashRunning: false,
      pendingMessageCount: 0, queuedMessages: [], cost: 0,
      tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      model: { provider: "example", id: "a-long-model-name-that-must-not-hide-composer-actions" }, thinkingLevel: "medium",
    };
    editor.shortcuts = { "composer.send.desktop": "mod+enter", "composer.send.mobile": "mod+enter" };
    editor.canStop = true;
    editor.onSelectModel = () => { document.body.dataset["lastPicker"] = "model"; };
    editor.onSelectThinking = () => { document.body.dataset["lastPicker"] = "thinking"; };
    editor.onStop = () => { document.body.dataset["lastStop"] = "stopped"; };
    editor.onSend = (_text, behavior) => { document.body.dataset["lastSend"] = behavior ?? "send"; return true; };
    await editor.updateComplete;
    editor.replaceText("Review the configuration");
  });
});

test("purpose hooks preserve compact geometry and independently operable settings/actions", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 760 });
  const editor = page.locator("prompt-editor");
  const root = editor.locator('[data-ui-context="composer"]');
  const toolbar = root.locator(".ui-composer-toolbar");
  const model = toolbar.locator('[data-composer-action="model"]');
  const thinking = toolbar.locator('[data-composer-action="thinking"]');
  const commands = toolbar.locator(".ui-composer-actions");
  const send = commands.locator('[data-composer-action="send"]');
  const stop = commands.locator('[data-composer-action="stop"]');
  expect(await model.locator(".model-id").evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true);
  const settingsBox = await toolbar.locator(".ui-composer-settings").boundingBox();
  const actionsBox = await commands.boundingBox();
  if (!settingsBox || !actionsBox) throw new Error("Missing toolbar geometry");
  expect(settingsBox.x + settingsBox.width).toBeLessThanOrEqual(actionsBox.x + 1);
  await model.click();
  await expect(page.locator("body")).toHaveAttribute("data-last-picker", "model");
  await thinking.click();
  await expect(page.locator("body")).toHaveAttribute("data-last-picker", "thinking");
  await send.focus();
  await send.press("Tab");
  await expect(stop).toBeFocused();
  await stop.press("Enter");
  await expect(page.locator("body")).toHaveAttribute("data-last-stop", "stopped");
});

test("model controls follow the active model without hiding composer actions", async ({ page }) => {
  const editor = page.locator("prompt-editor");
  await page.setViewportSize({ width: 320, height: 760 });
  await editor.evaluate(async (element: PromptEditor) => {
    element.projectId = "project";
    element.workspaceId = "workspace";
    element.canSteer = true;
    element.modelControls = [{
      id: "format",
      create({ model, sessionId, signal }) {
        if (model.id !== "configurable-long-model-name") return undefined;
        const select = document.createElement("select");
        select.className = "ui-select";
        select.setAttribute("aria-label", "Response format");
        select.append(new Option("Format: Text", "text"), new Option("Format: JSON (structured)", "json"));
        select.addEventListener("change", () => { document.body.dataset["format"] = `${sessionId}/${select.value}`; });
        signal.addEventListener("abort", () => { document.body.dataset["controlAborted"] = "true"; }, { once: true });
        return select;
      },
    }];
    await element.updateComplete;
  });
  const format = editor.getByRole("combobox", { name: "Response format" });
  await expect(format).toHaveCount(0);
  async function selectModel(id: string): Promise<void> {
    await editor.evaluate(async (element: PromptEditor, id) => {
      if (element.status === undefined) throw new Error("Missing fixture status");
      element.status = { ...element.status, model: { provider: "example", id } };
      await element.updateComplete;
    }, id);
  }
  await selectModel("configurable-long-model-name");
  const settings = editor.locator(".ui-composer-settings");
  const actions = editor.locator(".ui-composer-actions");
  await expect(settings.getByRole("combobox", { name: "Response format" })).toBeVisible();
  await format.click({ trial: true });
  await format.selectOption("json");
  await expect(page.locator("body")).toHaveAttribute("data-format", "browser-fixture/json");
  expect(await format.evaluate((select) => {
    const bounds = select.getBoundingClientRect();
    const slot = select.parentElement?.getBoundingClientRect();
    return slot !== undefined && bounds.left >= slot.left && bounds.right <= slot.right;
  })).toBe(true);
  for (const action of ["queue", "steer", "stop"]) {
    await actions.locator(`[data-composer-action="${action}"]`).click({ trial: true });
  }
  const settingsBox = await settings.boundingBox();
  const actionsBox = await actions.boundingBox();
  if (!settingsBox || !actionsBox) throw new Error("Missing toolbar geometry");
  expect(settingsBox.y + settingsBox.height).toBeLessThanOrEqual(actionsBox.y + 1);
  await page.setViewportSize({ width: 1100, height: 760 });
  await expect(format).toHaveValue("json");
  await selectModel("ordinary");
  await expect(format).toHaveCount(0);
  await expect(page.locator("body")).toHaveAttribute("data-control-aborted", "true");
});

test("a compact contributed button fits beside the stacked model label and streaming actions", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 760 });
  const editor = page.locator("prompt-editor");
  await editor.evaluate(async (element: PromptEditor) => {
    if (element.status === undefined) throw new Error("Missing fixture status");
    element.status = { ...element.status, model: { provider: "a-provider-with-a-long-name", id: "model-v2" } };
    element.canSteer = true;
    element.modelControls = [{
      id: "details",
      create() {
        const button = document.createElement("button");
        button.className = "ui-button ui-button--icon";
        button.setAttribute("aria-label", "Model details");
        button.textContent = "ⓘ";
        return button;
      },
    }, {
      id: "options",
      create() {
        const button = document.createElement("button");
        button.className = "ui-button";
        button.style.display = "inline-flex";
        button.textContent = "Model options";
        button.hidden = true;
        return button;
      },
    }];
    await element.updateComplete;
  });
  const toolbar = editor.locator(".ui-composer-toolbar");
  const modelButton = toolbar.getByRole("button", { name: "a-provider-with-a-long-name/model-v2" });
  const provider = await modelButton.locator(".model-provider").boundingBox();
  const modelId = await modelButton.locator(".model-id").boundingBox();
  if (!provider || !modelId) throw new Error("Missing stacked model label");
  expect(provider.y + provider.height).toBeLessThanOrEqual(modelId.y);
  const options = toolbar.locator("button").filter({ hasText: "Model options" });
  await expect(options).toBeHidden();
  const buttons = toolbar.getByRole("button");
  await expect(buttons).toHaveCount(6);
  const bounds = await buttons.evaluateAll((elements) => elements.map((button) => {
    const { top, left, right } = button.getBoundingClientRect();
    return { top, left, right };
  }));
  expect(new Set(bounds.map(({ top }) => top)).size).toBe(1);
  expect(bounds.every(({ left, right }) => left >= 0 && right <= 320)).toBe(true);
  await toolbar.getByRole("button", { name: "Model details" }).click({ trial: true });
  await page.setViewportSize({ width: 900, height: 760 });
  await options.evaluate((button: HTMLButtonElement) => { button.hidden = false; });
  await expect(options).toBeVisible();
});

test("configured defaults follow live queue/steer changes without losing editor focus or keyboard ownership", async ({ page }) => {
  const editor = page.locator("prompt-editor");
  const root = editor.locator('[data-ui-context="composer"]');
  const input = editor.locator(".cm-content");
  // CodeMirror's Android path delays Enter and can drop its modifiers before
  // public key handlers. Keep that existing editor issue outside this UI contract:
  // a modified letter chord exercises submission ownership on every browser.
  await setState(page, { shortcuts: { "composer.send.desktop": "mod+k", "composer.send.mobile": "mod+k" } });
  await input.focus();
  await expect(root).toHaveAttribute("data-default-action", "send");
  await setState(page, { canSteer: true });
  await expect(root).toHaveAttribute("data-default-action", "steer");
  await expect(root.locator('[data-composer-action="steer"]')).toHaveAttribute("data-default", "true");
  await expect(input).toBeFocused();
  await input.press("ControlOrMeta+k");
  await expect(page.locator("body")).toHaveAttribute("data-last-send", "steer");
  await editor.evaluate((element: PromptEditor) => { element.replaceText("Queue another request"); });
  await setState(page, { defaultStreamingBehavior: "followUp" });
  await expect(root).toHaveAttribute("data-default-action", "queue");
  await expect(root.locator('[data-composer-action="queue"]')).toHaveAttribute("data-default", "true");
  await expect(input).toBeFocused();
  await input.press("ControlOrMeta+k");
  await expect(page.locator("body")).toHaveAttribute("data-last-send", "followUp");
});

test("resizing to a narrow window keeps the same send shortcut", async ({ page }) => {
  const editor = page.locator("prompt-editor");
  const root = editor.locator('[data-ui-context="composer"]');
  // Leave the desktop binding at its default and make the touch override distinct.
  await setState(page, { shortcuts: { "composer.send.mobile": null } });
  await page.setViewportSize({ width: 1200, height: 800 });
  const coarse = await page.evaluate(() => matchMedia("(pointer: coarse)").matches);
  const expectedAction = coarse ? "none" : "send";
  await expect(root).toHaveAttribute("data-default-action", expectedAction);
  await page.setViewportSize({ width: 700, height: 800 });
  await expect(root).toHaveAttribute("data-default-action", expectedAction);
  const input = editor.locator(".cm-content");
  await input.press("Enter");
  if (coarse) {
    await expect(input.locator(".cm-line")).toHaveCount(2);
    await expect(page.locator("body")).not.toHaveAttribute("data-last-send");
  } else {
    await expect(page.locator("body")).toHaveAttribute("data-last-send", "send");
  }
});

test("Playground's default cue follows eligibility and can be removed without changing geometry", async ({ page }) => {
  const editor = page.locator("prompt-editor");
  const root = editor.locator('[data-ui-context="composer"]');
  const send = root.locator('[data-composer-action="send"]');
  const decoration = (element: Element) => {
    const style = getComputedStyle(element, "::after");
    return { content: style.content, border: parseFloat(style.borderBlockEndWidth) };
  };
  const before = await send.boundingBox();
  await page.evaluate(() => window.overlayFixture.applyTheme("playground:playground-dark"));
  expect((await send.evaluate(decoration)).content).not.toBe("none");
  expect((await send.evaluate(decoration)).border).toBeGreaterThan(0);
  expect(await send.boundingBox()).toEqual(before);
  await setState(page, { sending: true });
  expect((await send.evaluate(decoration)).content).toBe("none");
  await setState(page, { sending: false, canSteer: true });
  const steer = root.locator('[data-composer-action="steer"]');
  expect((await steer.evaluate(decoration)).border).toBeGreaterThan(0);
  expect((await root.locator('[data-composer-action="queue"]').evaluate(decoration)).content).toBe("none");
  await page.emulateMedia({ forcedColors: "active" });
  expect((await steer.evaluate(decoration)).border).toBeGreaterThan(0);
  await page.emulateMedia({ forcedColors: "none" });
  await page.evaluate(() => window.overlayFixture.applyTheme("themes:pi-web-dark"));
  expect((await steer.evaluate(decoration)).content).toBe("none");
});

import { expect, test } from "@playwright/test";

test("a question context can link to a workspace file without closing the form", async ({ page }) => {
  await page.goto("/questions.html");
  const chat = page.locator("chat-view");
  await chat.evaluate((element) => {
    element.addEventListener("workspace-file-open", (event) => {
      event.preventDefault();
      element.setAttribute("data-file-open-requested", "");
    }, { once: true });
  });
  const proposal = page.getByRole("link", { name: "current proposal", exact: true });
  await expect(proposal).toHaveAttribute("data-workspace-file", "proposal.md");
  await proposal.click();
  await expect(chat).toHaveAttribute("data-file-open-requested", "");
  await expect(page.getByRole("button", { name: "Send answers", exact: true })).toBeVisible();
});

test("an intervention shows actionable instructions without a separate chat reply", async ({ page }) => {
  await page.goto("/questions.html?intervention");
  const chat = page.locator("chat-view");
  await chat.evaluate((element) => {
    element.addEventListener("workspace-file-open", (event) => {
      event.preventDefault();
      element.setAttribute("data-file-open-requested", "");
    }, { once: true });
  });
  const request = page.getByRole("region", { name: "Input requested", exact: true });
  await expect(request.getByText("Upload the signed form.", { exact: true })).toBeInViewport();
  const instructions = request.getByRole("link", { name: "handoff instructions", exact: true });
  await expect(instructions).toBeInViewport();
  await expect(instructions).toHaveAttribute("data-workspace-file", "handoff.md");
  await instructions.click();
  await expect(chat).toHaveAttribute("data-file-open-requested", "");
  await expect(page.locator("prompt-editor .cm-content")).toBeVisible();
});

for (const short of [false, true]) {
  test(`question actions remain reachable and exclusive with chat${short ? " in a short viewport" : ""}`, async ({ page }, testInfo) => {
    if (short) await page.setViewportSize({ width: 390, height: 430 });
    await page.goto("/questions.html");
    const chat = page.locator("prompt-editor .cm-content");
    const answer = page.getByRole("button", { name: "Send answers", exact: true });
    const discard = page.getByRole("button", { name: "Discard questions", exact: true });
    const normalSend = page.locator('prompt-editor [data-composer-action="send"]');
    const request = page.locator(".ask-user-request");
    const card = request.locator("ask-user-card");
    const context = request.getByRole("heading", { name: "Proposal context", exact: true });
    await expect(context).toBeInViewport();
    const contextToCardGap = () => request.evaluate((element) => {
      const markdown = element.querySelector("formatted-text");
      const questions = element.querySelector("ask-user-card");
      if (!markdown || !questions) throw new Error("Expected separate context and questions");
      return questions.getBoundingClientRect().top - markdown.getBoundingClientRect().bottom;
    });
    const openGap = await contextToCardGap();
    expect(openGap).toBeGreaterThanOrEqual(0);
    await expect(answer).toBeInViewport({ ratio: 1 });
    await expect(discard).toBeInViewport({ ratio: 1 });
    await expect(chat).toBeHidden();
    await expect(normalSend).toBeHidden();
    await page.locator("chat-view .chat").evaluate((element) => { element.scrollTop = element.scrollHeight; });
    const lastAnswer = page.locator("ask-user-card textarea").last();
    await lastAnswer.fill("Keep this answer");
    await lastAnswer.press("Enter");
    await expect(answer).toBeInViewport({ ratio: 1 });
    await expect.poll(() => page.evaluate(() => window.questionFixture.result())).toEqual({ submissions: [], chats: 0 });
    await page.getByRole("button", { name: "Chat instead", exact: true }).click();
    await expect(chat).toBeVisible();
    await expect(chat).toBeFocused();
    await expect(chat).toHaveText("Unsent chat draft");
    await expect(answer).toBeHidden();
    await expect(discard).toBeHidden();
    await lastAnswer.fill("Edited while chatting");
    await expect(chat).toBeHidden();
    await expect(normalSend).toBeHidden();
    await expect(lastAnswer).toBeFocused();
    await expect(answer).toBeInViewport({ ratio: 1 });
    await answer.click();
    const confirm = page.getByRole("button", { name: "Send anyway", exact: true });
    await expect(confirm).toBeFocused();
    await expect(confirm).toBeInViewport({ ratio: 1 });
    await expect(discard).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: testInfo.outputPath("question-confirmation.png") });
    await confirm.click();
    await expect(chat).toBeVisible();
    await expect(chat).toHaveText("Unsent chat draft");
    await expect(answer).toHaveCount(0);
    await expect(context).toBeVisible();
    expect(await contextToCardGap()).toBeCloseTo(openGap);
    const questionsHeading = await card.getByRole("heading", { name: /^questions$/i }).boundingBox();
    const answersHeading = await page.getByRole("heading", { name: /^answers$/i }).boundingBox();
    if (!questionsHeading || !answersHeading) throw new Error("Expected visible Questions and Answers headings");
    expect(questionsHeading.x).toBeCloseTo(answersHeading.x);
    const historicalOption = page.getByText("Keep the current approach", { exact: true });
    await expect(historicalOption).toBeHidden();
    await card.locator("summary").click();
    await expect(historicalOption).toBeVisible();
    await expect(context).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.questionFixture.result())).toEqual({
      chats: 0, submissions: [{ answers: [{ id: "q11", values: [], otherText: "Edited while chatting" }] }],
    });
  });
}

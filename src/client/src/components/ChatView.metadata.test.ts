// @vitest-environment happy-dom
import { afterEach, expect, it } from "vitest";
import { ChatView } from "./ChatView";
import { chatTranscriptMessages } from "../chatTranscriptMessages";

const message = {
  role: "assistant" as const,
  entryId: "metadata-entry",
  parts: [{ type: "text" as const, text: "A reply." }],
  meta: { timestamp: "2026-10-15T20:10:00Z", model: { provider: "example", id: "model" }, thinkingLevel: "high" },
};

afterEach(() => { document.body.replaceChildren(); localStorage.clear(); });

it("keeps conversational roles available to assistive technology without repeated visual headings", async () => {
  const view = new ChatView();
  view.messages = [{ ...message, role: "user", entryId: "request" }, message, { ...message, role: "system", entryId: "notice" }];
  document.body.append(view);
  await view.updateComplete;

  const headers = [...(view.shadowRoot?.querySelectorAll(".msg-header") ?? [])];
  expect(headers).toHaveLength(3);
  expect(headers[0]?.querySelector(".visually-hidden")?.textContent).toBe("user");
  expect(headers[1]?.querySelector(".visually-hidden")?.textContent).toBe("assistant");
  expect(headers[0]?.querySelector(".label")).toBeNull();
  expect(headers[1]?.querySelector(".label")).toBeNull();
  expect(headers[2]?.querySelector(".label")?.textContent).toBe(chatTranscriptMessages.t("system"));

  // These hooks, unlike the remaining transcript DOM, are the supported theme contract.
  const bubbles = [...view.renderRoot.querySelectorAll<HTMLElement>(".chat-message")];
  expect(bubbles.map((bubble) => bubble.dataset["speaker"])).toEqual(["user", "assistant"]);
  for (const bubble of bubbles) {
    const content = bubble.querySelector(":scope > .chat-message-content");
    expect(content).not.toBeNull();
    expect(content?.querySelector(":scope > .chat-message-header")).not.toBeNull();
    expect(content?.querySelector(":scope > .chat-message-body")).not.toBeNull();
    expect(bubble.querySelector(".chat-message-meta")).not.toBeNull();
  }

  view.messages = [{ ...message, role: "user" }];
  await view.updateComplete;
  expect(view.renderRoot.querySelectorAll(".chat-message")).toHaveLength(1);
  expect(view.renderRoot.querySelector(".chat-message")?.getAttribute("data-speaker")).toBe("user");
});

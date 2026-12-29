import { ConversationLayout } from "../../src/client/src/components/ConversationLayout";
import { ChatView } from "../../src/client/src/components/ChatView";
import { PromptEditor } from "../../src/client/src/components/PromptEditor";
import { api, type AskUserSubmission } from "../../src/client/src/api";
import { normalizeMessages } from "../../src/client/src/chatMessages";
import type { AskUserRequest } from "../../src/shared/apiTypes";

api.commands = () => Promise.resolve([]);
api.models = () => Promise.resolve({ models: [] });
const host = document.createElement("main");
host.style.cssText = "position: fixed; inset: 0; height: 100dvh; overflow: hidden";
const root = host.attachShadow({ mode: "open" });
const style = document.createElement("style");
style.textContent = `
  :host { --pi-bg: #161616; --pi-surface: #252525; --pi-text: #eee; --pi-border: #555; --pi-border-muted: #444; --pi-muted: #aaa; --pi-accent: #aaf; --pi-accent-border: #7777bc; --pi-selection-bg: #33334f; --pi-surface-hover: #333; --pi-text-bright: #fff; --pi-warning: #eda; --pi-success: #4c8; background: var(--pi-bg); color: var(--pi-text); font-family: system-ui; }
  conversation-layout { height: 100%; max-width: 900px; margin-inline: auto; }
`;
root.append(style);
const layout = new ConversationLayout();
const chat = new ChatView();
chat.sessionId = "question-fixture";
chat.workspaceContext = { machineId: "local", projectId: "project", workspaceId: "workspace", root: "/workspace" };
chat.askDraftSessionId = "local:question-fixture";
chat.onQuestionActionsChange = (actions) => { layout.questionActions = actions; };
const editor = new PromptEditor();
editor.sessionId = chat.sessionId;
editor.slot = "composer";
layout.onChatMode = () => { editor.focusInput(); };
const ask: AskUserRequest = {
  askId: "tall-questions", askedAt: "2026-07-20T10:00:00.000Z",
  context: "### Proposal context\n\nReview the [current proposal](file://./proposal.md) before answering.",
  questions: Array.from({ length: 12 }, (_, index) => ({
    id: `q${String(index)}`, question: `Question ${String(index + 1)}: Which approach would you prefer for this part of the work?`,
    options: index === 0 ? [{ value: "a", label: "Keep the current approach" }] : [],
  })),
};
let submissions: AskUserSubmission[] = [];
let chats = 0;
chat.onSubmitAsk = (_id, submission) => {
  submissions.push(submission);
  const questions = ask.questions.map((question) => {
    const answer = submission.answers.find(({ id }) => id === question.id);
    return { question, answered: answer !== undefined, values: answer?.values ?? [], ...(answer?.otherText === undefined ? {} : { otherText: answer.otherText }) };
  });
  chat.messages = [...chat.messages, { role: "user", parts: [{ type: "askUserRecord", outcome: {
    askId: ask.askId, askedAt: ask.askedAt, closedAt: "2026-07-20T10:05:00.000Z", reason: "submitted",
    questions, answeredCount: submission.answers.length, unansweredIds: questions.filter(({ answered }) => !answered).map(({ question }) => question.id),
    summary: "Answers delivered",
  } }] }];
};
editor.onSend = () => { chats++; return Promise.resolve(true); };
layout.append(chat, editor);
root.append(layout);
document.body.append(host);
await editor.updateComplete;
editor.replaceText("Unsent chat draft");
function openQuestions(): void {
  submissions = [];
  chats = 0;
  chat.messages = [
    { role: "assistant", parts: [{ type: "text", text: "Please answer these questions before we continue." }] },
    { role: "tool", parts: [{ type: "askUserQuestion", ask }] },
  ];
}
window.questionFixture = { openQuestions, result: () => ({ submissions, chats }) };
if (new URLSearchParams(location.search).has("intervention")) {
  const reason = "Upload the signed form.";
  const context = "1. Open the [handoff instructions](file://./handoff.md).\n2. Upload the signed form to the portal.";
  chat.messages = normalizeMessages([
    { role: "assistant", content: [{ type: "toolCall", id: "intervene", name: "request_human_intervention", arguments: { reason, context } }] },
    { role: "toolResult", toolCallId: "intervene", toolName: "request_human_intervention", isError: false, entryId: "intervention",
      content: [{ type: "text", text: "Needs human input: Upload the signed form." }], details: { interventionRequired: true, reason, context } },
  ]);
} else {
  openQuestions();
}

declare global {
  interface Window {
    questionFixture: { openQuestions: typeof openQuestions; result: () => { submissions: AskUserSubmission[]; chats: number } };
  }
}

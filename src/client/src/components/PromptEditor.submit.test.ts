// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { machineSessionKey } from "../machineKeys";
import { clearStagedAttachments, loadStagedAttachments, saveStagedAttachments, type PendingAttachment } from "../promptAttachmentStaging";
import { loadDraft } from "../promptDraftStorage";
import { PromptEditor } from "./PromptEditor";
import { installPopoverFake } from "./anchoredPopup.testSupport";

installPopoverFake();

const SESSION_A = "submit-session-a";
const SESSION_B = "submit-session-b";
const KEY_A = machineSessionKey("local", SESSION_A);
const KEY_B = machineSessionKey("local", SESSION_B);

const sampleAttachment: PendingAttachment = {
  id: "att-1",
  kind: "image",
  name: "diagram.png",
  mimeType: "image/png",
  data: "QUJD",
  size: 3,
};

afterEach(() => {
  document.body.replaceChildren();
  localStorage.clear();
  clearStagedAttachments(KEY_A);
  clearStagedAttachments(KEY_B);
  vi.restoreAllMocks();
});

async function mountEditor(sessionId = SESSION_A): Promise<PromptEditor> {
  const editor = new PromptEditor();
  editor.machineId = "local";
  editor.sessionId = sessionId;
  document.body.append(editor);
  await editor.updateComplete;
  return editor;
}

function clickSend(editor: PromptEditor): void {
  const button = editor.shadowRoot?.querySelector<HTMLButtonElement>(".send-button");
  if (button === null || button === undefined) throw new Error("Expected send button");
  button.click();
}

describe("PromptEditor confirm-before-clear submission", () => {
  it("retains editor text, localStorage draft, and staged attachments on failed submit, then clears on retry", async () => {
    saveStagedAttachments(KEY_A, [sampleAttachment]);
    const editor = await mountEditor(SESSION_A);
    editor.replaceText("Long carefully written prompt");
    await editor.updateComplete;

    const onSend = vi.fn<NonNullable<PromptEditor["onSend"]>>()
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);
    editor.onSend = onSend;

    clickSend(editor);
    await vi.waitFor(() => { expect(onSend).toHaveBeenCalledTimes(1); });
    await editor.updateComplete;

    expect(editor.view?.state.doc.toString()).toBe("Long carefully written prompt");
    expect(loadDraft(KEY_A)).toBe("Long carefully written prompt");
    expect(editor.shadowRoot?.querySelectorAll(".attachment-chip")).toHaveLength(1);
    expect(editor.shadowRoot?.querySelector(".chip-error")).toBeNull();

    clickSend(editor);
    await vi.waitFor(() => { expect(editor.view?.state.doc.toString()).toBe(""); });
    await editor.updateComplete;

    expect(onSend).toHaveBeenCalledTimes(2);
    expect(loadDraft(KEY_A)).toBe("");
    expect(loadStagedAttachments(KEY_A)).toEqual([]);
    expect(editor.shadowRoot?.querySelectorAll(".attachment-chip")).toHaveLength(0);
  });

  it("retains draft and attachments when onSend rejects", async () => {
    saveStagedAttachments(KEY_A, [sampleAttachment]);
    const editor = await mountEditor(SESSION_A);
    editor.replaceText("Prompt that hit network error");
    await editor.updateComplete;

    editor.onSend = vi.fn<NonNullable<PromptEditor["onSend"]>>().mockRejectedValueOnce(new Error("HTTP 413"));

    clickSend(editor);
    await vi.waitFor(() => {
      expect(editor.shadowRoot?.querySelector("footer")?.dataset["busy"]).toBe("false");
    });

    expect(editor.view?.state.doc.toString()).toBe("Prompt that hit network error");
    expect(loadDraft(KEY_A)).toBe("Prompt that hit network error");
    expect(editor.shadowRoot?.querySelectorAll(".attachment-chip")).toHaveLength(1);
    expect(editor.shadowRoot?.querySelector(".chip-error")).toBeNull();
  });

  it("prevents double-submit on the same session while allowing sends on another session", async () => {
    const editor = await mountEditor(SESSION_A);
    editor.replaceText("First session prompt");
    await editor.updateComplete;

    let finishA: ((accepted: boolean) => void) | undefined;
    const onSend = vi.fn<NonNullable<PromptEditor["onSend"]>>()
      .mockImplementationOnce(() => new Promise<boolean>((resolve) => { finishA = resolve; }))
      .mockResolvedValueOnce(true);
    editor.onSend = onSend;

    clickSend(editor);
    clickSend(editor);
    await editor.updateComplete;

    expect(onSend).toHaveBeenCalledTimes(1);
    expect(editor.shadowRoot?.querySelector("footer")?.dataset["busy"]).toBe("true");

    editor.sessionId = SESSION_B;
    await editor.updateComplete;
    expect(editor.shadowRoot?.querySelector("footer")?.dataset["busy"]).toBe("false");

    editor.replaceText("Second session prompt");
    clickSend(editor);
    await vi.waitFor(() => { expect(onSend).toHaveBeenCalledTimes(2); });
    await vi.waitFor(() => { expect(editor.view?.state.doc.toString()).toBe(""); });

    finishA?.(true);
    await vi.waitFor(() => { expect(loadDraft(KEY_A)).toBe(""); });
  });

  it("clears the originating session's stored draft and attachments when an accepted send finishes after switching away", async () => {
    saveStagedAttachments(KEY_A, [sampleAttachment]);
    const editor = await mountEditor(SESSION_A);
    editor.replaceText("Upload in progress");
    await editor.updateComplete;

    let finishA: ((accepted: boolean) => void) | undefined;
    editor.onSend = vi.fn<NonNullable<PromptEditor["onSend"]>>(
      () => new Promise<boolean>((resolve) => { finishA = resolve; }),
    );

    clickSend(editor);
    editor.sessionId = SESSION_B;
    await editor.updateComplete;
    editor.replaceText("Draft in B");

    expect(loadDraft(KEY_A)).toBe("Upload in progress");
    expect(loadStagedAttachments(KEY_A)).toEqual([sampleAttachment]);

    finishA?.(true);
    await vi.waitFor(() => { expect(loadDraft(KEY_A)).toBe(""); });
    expect(loadStagedAttachments(KEY_A)).toEqual([]);
    expect(editor.view?.state.doc.toString()).toBe("Draft in B");

    editor.sessionId = SESSION_A;
    await editor.updateComplete;
    expect(editor.view?.state.doc.toString()).toBe("");
    expect(editor.shadowRoot?.querySelectorAll(".attachment-chip")).toHaveLength(0);
  });

  it("preserves the originating session's stored draft and attachments when a failed send finishes after switching away", async () => {
    saveStagedAttachments(KEY_A, [sampleAttachment]);
    const editor = await mountEditor(SESSION_A);
    editor.replaceText("Will fail while away");
    await editor.updateComplete;

    let finishA: ((accepted: boolean) => void) | undefined;
    editor.onSend = vi.fn<NonNullable<PromptEditor["onSend"]>>(
      () => new Promise<boolean>((resolve) => { finishA = resolve; }),
    );

    clickSend(editor);
    editor.sessionId = SESSION_B;
    await editor.updateComplete;

    finishA?.(false);
    await Promise.resolve();
    await editor.updateComplete;

    expect(loadDraft(KEY_A)).toBe("Will fail while away");
    expect(loadStagedAttachments(KEY_A)).toEqual([sampleAttachment]);

    editor.sessionId = SESSION_A;
    await editor.updateComplete;
    expect(editor.view?.state.doc.toString()).toBe("Will fail while away");
    expect(editor.shadowRoot?.querySelectorAll(".attachment-chip")).toHaveLength(1);
  });

  it("preserves edits typed while a send is in flight", async () => {
    const editor = await mountEditor(SESSION_A);
    editor.replaceText("Initial prompt");
    await editor.updateComplete;

    let finish: ((accepted: boolean) => void) | undefined;
    editor.onSend = vi.fn<NonNullable<PromptEditor["onSend"]>>(
      () => new Promise<boolean>((resolve) => { finish = resolve; }),
    );

    clickSend(editor);
    editor.replaceText("Follow-up typed during send");
    finish?.(true);
    await vi.waitFor(() => {
      expect(editor.shadowRoot?.querySelector("footer")?.dataset["busy"]).toBe("false");
    });

    expect(editor.view?.state.doc.toString()).toBe("Follow-up typed during send");
    expect(loadDraft(KEY_A)).toBe("Follow-up typed during send");
  });
});

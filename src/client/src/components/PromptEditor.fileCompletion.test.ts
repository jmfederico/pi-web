// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { api, type FileSuggestion } from "../api";
import type { AutocompleteMenu } from "./AutocompleteMenu";
import { PromptEditor } from "./PromptEditor";
import { installPopoverFake } from "./anchoredPopup.testSupport";

installPopoverFake();

afterEach(() => {
  document.body.replaceChildren();
  localStorage.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function mountEditor() {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  const editor = new PromptEditor();
  editor.projectId = "project";
  editor.workspaceId = "workspace-a";
  document.body.append(editor);
  await editor.updateComplete;
  editor.focusInput();
  const view = editor.view;
  const menu = editor.shadowRoot?.querySelector<AutocompleteMenu>("autocomplete-menu");
  if (view === undefined || menu == null) throw new Error("Expected a mounted editor and completion menu");
  const type = (text: string) => {
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text }, selection: { anchor: text.length } });
  };
  return { editor, view, menu, type };
}

function pendingFiles() {
  let resolve!: (files: FileSuggestion[]) => void;
  const promise = new Promise<FileSuggestion[]>((done) => { resolve = done; });
  return { promise, resolve };
}

describe("PromptEditor file completions", () => {
  it("queries just the final text after a burst of typing, and Tab starts the next lookup immediately", async () => {
    const files = vi.spyOn(api, "files").mockResolvedValue([{ path: "README.md", kind: "tracked" }]);
    const { editor, view, menu, type } = await mountEditor();
    type("@r");
    await vi.advanceTimersByTimeAsync(100);
    type("@re");
    await vi.advanceTimersByTimeAsync(100);
    type("@rea");
    expect(files).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(150);
    expect(files).toHaveBeenCalledOnce();
    expect(files.mock.calls[0]?.slice(0, 2)).toEqual(["rea", { scope: "tracked", machineId: "local", projectId: "project", workspaceId: "workspace-a" }]);
    expect(menu.items.map((item) => item.insertText)).toEqual(["@README.md"]);

    type("@read");
    await editor.updateComplete;
    expect(menu.items).toEqual([]);
    view.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }));
    expect(files).toHaveBeenCalledTimes(2);
    expect(files.mock.calls[1]?.[0]).toBe("read");
    await vi.advanceTimersByTimeAsync(150);
    expect(files).toHaveBeenCalledTimes(2);
  });

  it("aborts obsolete lookups and ignores results that arrive after cancellation", async () => {
    const stale = pendingFiles();
    const files = vi.spyOn(api, "files")
      .mockReturnValueOnce(stale.promise)
      .mockResolvedValueOnce([{ path: "README.md", kind: "tracked" }]);
    const { menu, type } = await mountEditor();
    type("@r");
    await vi.advanceTimersByTimeAsync(150);
    const signal = files.mock.calls[0]?.[2]?.signal;
    expect(signal?.aborted).toBe(false);

    type("@re");
    expect(signal?.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(150);
    stale.resolve([{ path: "report.md", kind: "tracked" }]);
    await vi.advanceTimersByTimeAsync(0);
    expect(menu.items.map((item) => item.insertText)).toEqual(["@README.md"]);
  });

  it("does not start a queued lookup after Escape, or show an in-flight one after switching workspace", async () => {
    const pending = pendingFiles();
    const files = vi.spyOn(api, "files").mockReturnValue(pending.promise);
    const { editor, view, menu, type } = await mountEditor();
    type("@r");
    view.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await vi.advanceTimersByTimeAsync(150);
    expect(files).not.toHaveBeenCalled();

    type("@re");
    await vi.advanceTimersByTimeAsync(150);
    editor.workspaceId = "workspace-b";
    await editor.updateComplete;
    expect(files.mock.calls[0]?.[2]?.signal?.aborted).toBe(true);
    pending.resolve([{ path: "README.md", kind: "tracked" }]);
    await vi.advanceTimersByTimeAsync(0);
    expect(menu.items).toEqual([]);
  });

  it("keeps cached child suggestions visible when a directory is picked", async () => {
    const files = vi.spyOn(api, "files")
      .mockResolvedValueOnce([{ path: "src/index.ts", kind: "tracked" }])
      .mockResolvedValueOnce([{ path: "src/", kind: "tracked" }]);
    const { editor, view, menu, type } = await mountEditor();
    type("@src/");
    await vi.advanceTimersByTimeAsync(150);
    type("@sr");
    await vi.advanceTimersByTimeAsync(150);
    expect(menu.items.map((item) => item.insertText)).toEqual(["@src/"]);

    view.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await editor.updateComplete;
    expect(view.state.doc.toString()).toBe("@src/");
    expect(menu.items.map((item) => item.insertText)).toEqual(["@src/index.ts"]);
    expect(files).toHaveBeenCalledTimes(2);
  });

  it("reuses exact queries with fresh replacement ranges, but not across scopes, workspaces, or after expiry", async () => {
    const files = vi.spyOn(api, "files").mockResolvedValue([{ path: "src/", kind: "tracked" }]);
    const { editor, menu, type } = await mountEditor();
    type("@src");
    await vi.advanceTimersByTimeAsync(150);
    type("open @src");
    await editor.updateComplete;
    expect(files).toHaveBeenCalledOnce();
    expect(menu.items[0]).toMatchObject({ insertText: "@src/", replaceFrom: 5, replaceTo: 9 });

    type("!@src");
    await vi.advanceTimersByTimeAsync(150);
    expect(files.mock.calls[1]?.[1].scope).toBe("all");
    expect(menu.items[0]?.insertText).toBe("!@src/");

    await vi.advanceTimersByTimeAsync(5_000);
    type("@src");
    await vi.advanceTimersByTimeAsync(150);
    expect(files).toHaveBeenCalledTimes(3);
    expect(files.mock.calls[2]?.[1].scope).toBe("tracked");

    editor.workspaceId = "workspace-b";
    await editor.updateComplete;
    type("open @src");
    await vi.advanceTimersByTimeAsync(150);
    expect(files).toHaveBeenCalledTimes(4);
    expect(files.mock.calls[3]?.[1].workspaceId).toBe("workspace-b");
  });
});

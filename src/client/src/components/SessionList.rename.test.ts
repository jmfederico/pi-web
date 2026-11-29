// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionInfo } from "../api";
import { installPopoverFake } from "./anchoredPopup.testSupport";
installPopoverFake();
import { SessionList } from "./SessionList";

afterEach(() => {
  document.body.replaceChildren();
  localStorage.clear();
  vi.restoreAllMocks();
});

function session(id: string, overrides: Partial<SessionInfo> = {}): SessionInfo {
  return {
    id, path: `/sessions/${id}.jsonl`, cwd: "/workspace",
    created: "2026-06-09T00:00:00.000Z", modified: "2026-06-09T00:00:00.000Z",
    messageCount: 1, firstMessage: id, persisted: true, ...overrides,
  };
}

async function mount(sessions: SessionInfo[], onRename?: (session: SessionInfo) => void): Promise<SessionList> {
  const list = new SessionList();
  list.sessions = sessions;
  if (onRename !== undefined) list.onRename = onRename;
  document.body.append(list);
  await list.updateComplete;
  return list;
}

function shadow(list: SessionList): ShadowRoot {
  if (!list.shadowRoot) throw new Error("Missing shadow root");
  return list.shadowRoot;
}

function row(list: SessionList, id: string): HTMLElement {
  const result = list.shadowRoot?.querySelector<HTMLElement>(`.action-row[title="/sessions/${id}.jsonl"]`);
  if (!result) throw new Error(`Missing row ${id}`);
  return result;
}

async function openMenu(list: SessionList, id: string): Promise<HTMLElement> {
  row(list, id).querySelector<HTMLButtonElement>(".action-menu-toggle")?.click();
  await list.updateComplete;
  const menu = list.shadowRoot?.querySelector<HTMLElement>(".action-menu-panel");
  if (!menu) throw new Error("Missing menu");
  return menu;
}

function button(root: ParentNode, label: string): HTMLButtonElement {
  const result = [...root.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent.trim() === label);
  if (!result) throw new Error(`Missing button ${label}`);
  return result;
}

describe("session rename action", () => {
  it("renames the session whose menu opened, then closes the menu", async () => {
    const rename = vi.fn();
    const list = await mount([session("first"), session("second")], rename);
    const menu = await openMenu(list, "second");

    button(menu, "Rename session…").click();
    await list.updateComplete;

    expect(rename.mock.calls).toEqual([[expect.objectContaining({ id: "second" })]]);
    expect(list.shadowRoot?.querySelector(".action-menu-panel")).toBeNull();
  });

  it("offers renaming for a resumable session but not for a transient new one", async () => {
    const plain = session("plain");
    // A cached new session has not been persisted by the daemon yet, so the
    // daemon has no session file to name.
    const transient = session("transient", { persisted: false });
    const list = await mount([plain, transient], vi.fn());

    expect((await openMenu(list, "plain")).textContent).toContain("Rename session…");
    expect((await openMenu(list, "transient")).textContent).not.toContain("Rename session…");
  });

  it("keeps archived sessions read-only in the menu", async () => {
    const listing = await mount([session("archived", { archived: true, archivedAt: "2026-06-09T00:00:00.000Z" })], vi.fn());

    button(shadow(listing), "▸ Archived").click();
    await listing.updateComplete;

    expect((await openMenu(listing, "archived")).textContent).not.toContain("Rename session…");
  });
});

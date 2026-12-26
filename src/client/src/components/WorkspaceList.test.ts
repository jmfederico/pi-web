// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi, type Mock, type MockInstance } from "vitest";
import { trustApi } from "../api";
import { localization } from "../localization/browser";
import { workspaceRemovalActionLabel } from "../workspaceDeletion";
import type { Workspace, WorkspaceTrustResponse } from "../api";
import type { MachineStatusSnapshot } from "../../../shared/machineStatus";
import { machineStatusSnapshot } from "../machineStatus.testSupport";
import { installPopoverFake } from "./anchoredPopup.testSupport";
installPopoverFake();
import { WorkspaceList } from "./WorkspaceList";

let restoreClipboardStub: () => void = () => undefined;
let fetchRequests: MockInstance<typeof fetch>;

beforeEach(() => {
  fetchRequests = vi.spyOn(globalThis, "fetch");
});

beforeEach(() => {
  // Every menu open loads trust, including removal and clipboard scenarios.
  vi.spyOn(trustApi, "workspaceTrust").mockImplementation((_projectId, workspaceId) =>
    Promise.resolve({ path: `/repo/${workspaceId}`, decision: true, trusted: true }),
  );
});

afterEach(() => {
  const escapedRequests = [...fetchRequests.mock.calls];
  vi.restoreAllMocks();
  restoreClipboardStub();
  restoreClipboardStub = () => undefined;
  document.body.replaceChildren();
  localStorage.clear();
  expect(escapedRequests).toEqual([]);
});

describe("workspace sidebar styling contract", () => {
  it("adds anatomy hooks to existing elements and keeps menu activation independent", async () => {
    // Distinct opaque IDs must not collapse to the same action-popup ID.
    const first = workspace("feature?one");
    const second = workspace("feature/one");
    const list = await mountWorkspaceList([first, second]);
    list.selected = first;
    list.onSelect = vi.fn();
    list.workspaceLabelItems = () => [{ type: "text", text: "Details" }];
    await list.updateComplete;

    const root = list.shadowRoot;
    if (root === null) throw new Error("Expected a shadow root");
    const section = root.querySelector("section");
    const row = rowFor(list, second.label);
    const controls = [...root.querySelectorAll(".ui-nav-row-action")].map((action) => action.getAttribute("aria-controls"));
    expect(new Set(controls).size).toBe(2);
    expect(section?.getAttribute("data-ui-context")).toBe("workspaces");
    expect(section?.getAttribute("data-collapsed")).toBe("false");
    expect(section?.querySelector(".ui-nav-list")).not.toBeNull();
    expect(row.matches(".ui-nav-row")).toBe(true);
    expect(row.querySelector(":scope > .ui-nav-row-main")).not.toBeNull();
    expect(row.querySelector(".ui-nav-row-label")).not.toBeNull();
    expect(row.querySelector(".ui-nav-row-meta")).not.toBeNull();
    const actions = row.querySelector(":scope > .ui-nav-row-actions");
    expect(actions?.parentElement).toBe(row);
    const trigger = actions?.querySelector<HTMLButtonElement>(".ui-nav-row-action");
    if (!trigger) throw new Error("Expected a row action");
    expect(trigger.classList.contains("ui-popup-trigger")).toBe(true);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    trigger.click();
    await list.updateComplete;
    await expectTrustLoaded(list, true);
    const panel = root.getElementById(trigger.getAttribute("aria-controls") ?? "");
    expect(panel).not.toBeNull();
    expect(panel?.matches(".ui-nav-row-menu.ui-menu.ui-popup-panel[popover]")).toBe(true);
    expect(panel?.getAttribute("data-ui-context")).toBe("workspace-actions");
    expect(trigger.getAttribute("aria-controls")).toBe(panel?.id);
    expect(panel?.id).not.toBe("");
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(list.onSelect).not.toHaveBeenCalled();
    expect(list.selected).toBe(first);
    expect(row.getAttribute("data-current")).toBe("false");
    expect(row.hasAttribute("aria-current")).toBe(false);
    trigger.click();
    await list.updateComplete;
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(row.querySelector(".ui-nav-row-menu")).toBeNull();
    const main = row.querySelector<HTMLElement>(".ui-nav-row-main");
    if (main === null) throw new Error("Expected row content");
    main.click();
    expect(list.onSelect).toHaveBeenCalledExactlyOnceWith(second);
  });

  it("keeps intervention attention independent from actual work and unread", async () => {
    const first = workspace("first");
    const list = await mountWorkspaceList([first], machineStatusSnapshot({ workspaces: { first: { "core:intervention-required": true, "core:working": true, "core:unread": true } } }));
    const row = rowFor(list, "first");
    expect(row.getAttribute("data-activity")).toBe("intervention-required");
    expect(row.getAttribute("data-busy")).toBe("true");
    expect(row.querySelector(".unread-ring .intervention-required .activity-indicator.session")).not.toBeNull();
    list.statusSnapshot = machineStatusSnapshot({ workspaces: { first: { "core:intervention-required": true } } });
    await list.updateComplete;
    expect(row.getAttribute("data-activity")).toBe("intervention-required");
    expect(row.getAttribute("data-busy")).toBe("false");
    expect(row.querySelector(".unread-ring")).toBeNull();
    expect(row.querySelector(".activity-indicator.intervention-required")?.getAttribute("title")).toBe("Needs input");
    expect(row.querySelector(".activity-indicator.session")).toBeNull();
  });

  it("refreshes current, activity, busy and unread hooks without replacing the row", async () => {
    const first = workspace("first");
    const second = workspace("second");
    const list = await mountWorkspaceList([first, second]);
    const row = rowFor(list, "first");
    expect(row.getAttribute("data-current")).toBe("false");
    expect(row.hasAttribute("aria-current")).toBe(false);
    expect(row.getAttribute("data-activity")).toBe("idle");
    expect(row.getAttribute("data-busy")).toBe("false");
    expect(row.getAttribute("data-unread")).toBe("false");
    list.selected = { ...first };
    list.statusSnapshot = machineStatusSnapshot({ workspaces: { first: { "core:working": true, "core:unread": true } } });
    await list.updateComplete;
    expect(rowFor(list, "first")).toBe(row);
    expect(row.getAttribute("data-current")).toBe("true");
    expect(row.getAttribute("aria-current")).toBe("true");
    expect(row.getAttribute("data-activity")).toBe("session");
    expect(row.getAttribute("data-busy")).toBe("true");
    expect(row.getAttribute("data-unread")).toBe("true");

    list.selected = second;
    list.statusSnapshot = machineStatusSnapshot({ revision: 2, workspaces: { first: { "core:terminal": true } } });
    await list.updateComplete;
    expect(row.getAttribute("data-current")).toBe("false");
    expect(row.hasAttribute("aria-current")).toBe(false);
    expect(rowFor(list, "second").getAttribute("aria-current")).toBe("true");
    expect(row.getAttribute("data-activity")).toBe("terminal");
    expect(row.getAttribute("data-busy")).toBe("false");
    expect(row.getAttribute("data-unread")).toBe("false");

    list.workspaceRemovalStatuses = new Map([[first.id, "removing"]]);
    await list.updateComplete;
    expect(row.getAttribute("data-busy")).toBe("true");
    expect(row.getAttribute("data-activity")).toBe("terminal");
    list.statusSnapshot = undefined;
    await list.updateComplete;
    expect(row.getAttribute("data-activity")).toBe("idle");
    expect(row.getAttribute("data-busy")).toBe("true");
    list.workspaceRemovalStatuses = new Map();
    await list.updateComplete;
    expect(row.getAttribute("data-activity")).toBe("idle");
    expect(row.getAttribute("data-busy")).toBe("false");
  });

  it("exposes collapse hooks on the existing section and toggle", async () => {
    const first = workspace("first");
    const second = workspace("second");
    const list = await mountWorkspaceList([first, second]);
    list.collapsible = true;
    list.onToggleCollapsed = vi.fn(() => { list.collapsed = !list.collapsed; });
    await list.updateComplete;
    const section = list.shadowRoot?.querySelector("section");
    const toggle = section?.querySelector<HTMLButtonElement>(".ui-nav-section-toggle");
    if (!section || !toggle) throw new Error("Expected a collapsible section");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    toggle.click();
    await list.updateComplete;
    expect(list.onToggleCollapsed).toHaveBeenCalledTimes(1);
    expect(section.getAttribute("data-collapsed")).toBe("true");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(section.querySelector(".ui-nav-list")).toBeNull();
    toggle.click();
    await list.updateComplete;
    expect(section.getAttribute("data-collapsed")).toBe("false");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(section.querySelectorAll(".ui-nav-list > .ui-nav-row")).toHaveLength(2);
  });
});

describe("workspace move actions", () => {
  it.each([0, 1, 2])("disables only boundary moves for row %i in parent order", async (index) => {
    const workspaces = [workspace("z"), workspace("a"), workspace("m")];
    const item = workspaces[index];
    if (item === undefined) throw new Error("Expected a workspace");
    const list = await mountWorkspaceList(workspaces);
    const onMove = vi.fn();
    list.onMove = onMove;
    openMenu(list, item.label);
    await list.updateComplete;

    const up = moveButton(list, "Move up");
    const down = moveButton(list, "Move down");
    expect(up.disabled).toBe(index === 0);
    expect(down.disabled).toBe(index === 2);
    (index === 0 ? up : index === 2 ? down : undefined)?.click();
    expect(onMove).not.toHaveBeenCalled();
    expect(list.shadowRoot?.querySelector(".workspace-menu-panel")).not.toBeNull();
  });

  it("moves focus to the enabled direction at a boundary in a standalone row menu", async () => {
    const [first, second] = [workspace("a"), workspace("b")];
    const list = await mountWorkspaceList([first, second]);
    list.actionsFor = second.id;
    list.onMove = () => { list.workspaces = [second, first]; };
    await list.updateComplete;
    const up = moveButton(list, "Move up");
    up.focus();
    up.click();
    await list.updateComplete;
    expect(up.disabled).toBe(true);
    expect(list.shadowRoot?.activeElement).toBe(moveButton(list, "Move down"));
  });

  it("disables both directions for a single workspace", async () => {
    const list = await mountWorkspaceList([workspace("only")]);
    list.onMove = vi.fn();
    openMenu(list, "only");
    await list.updateComplete;
    expect(moveButton(list, "Move up").disabled).toBe(true);
    expect(moveButton(list, "Move down").disabled).toBe(true);
  });

  it.each([-1, 1] as const)("keeps the menu open for repeated moves with direction %i without selecting", async (direction) => {
    const workspaces: [Workspace, Workspace, Workspace] = [workspace("z"), workspace("a"), workspace("m")];
    const list = await mountWorkspaceList(workspaces);
    const onSelect = vi.fn();
    const onMove = vi.fn((item: Workspace, delta: -1 | 1) => {
      const reordered = [...list.workspaces];
      const index = reordered.indexOf(item);
      reordered.splice(index, 1);
      reordered.splice(index + delta, 0, item);
      list.workspaces = reordered;
    });
    list.onSelect = onSelect;
    list.onMove = onMove;
    list.selected = workspaces[0];
    const row = rowFor(list, "a");
    openMenu(list, "a");
    await list.updateComplete;
    const action = moveButton(list, direction === -1 ? "Move up" : "Move down");
    action.focus();
    action.click();
    await list.updateComplete;

    expect(onMove).toHaveBeenCalledExactlyOnceWith(workspaces[1], direction);
    expect(onSelect).not.toHaveBeenCalled();
    expect(list.selected).toBe(workspaces[0]);
    expect(list.shadowRoot?.querySelector(".workspace-menu-panel")).not.toBeNull();
    expect(rowFor(list, "a")).toBe(row);
    expect([...(list.shadowRoot?.querySelectorAll(".action-row") ?? [])].indexOf(row)).toBe(1 + direction);
    expect(action.disabled).toBe(true);
    const reverse = moveButton(list, direction === -1 ? "Move down" : "Move up");
    expect(list.shadowRoot?.activeElement).toBe(reverse);
    reverse.click();
    await list.updateComplete;
    expect(onMove).toHaveBeenLastCalledWith(workspaces[1], -direction);
    expect(list.workspaces).toEqual(workspaces);
    expect(list.shadowRoot?.querySelector(".workspace-menu-panel")).not.toBeNull();
    expect(action.disabled).toBe(false);
    document.body.click();
    await list.updateComplete;
    expect(list.shadowRoot?.querySelector(".workspace-menu-panel")).toBeNull();
  });

  it("leaves ordering unchanged when the parent only receives the callback", async () => {
    const workspaces = [workspace("z"), workspace("a")];
    const list = await mountWorkspaceList(workspaces);
    list.onMove = vi.fn();
    openMenu(list, "z");
    await list.updateComplete;
    moveButton(list, "Move down").click();
    await list.updateComplete;
    expect(list.workspaces).toBe(workspaces);
    expect(list.workspaces.map((item) => item.id)).toEqual(["z", "a"]);
    expect(list.shadowRoot?.querySelector(".workspace-menu-panel")).not.toBeNull();
  });
});

function moveButton(list: WorkspaceList, label: string): HTMLButtonElement {
  const button = [...(list.shadowRoot?.querySelectorAll<HTMLButtonElement>(".workspace-menu-actions button") ?? [])]
    .find((candidate) => candidate.textContent === label);
  if (button === undefined) throw new Error(`Expected ${label}`);
  return button;
}

describe("workspace drag ordering", () => {
  it("forwards a drop without selecting or changing order before acknowledgement", async () => {
    const workspaces = [workspace("a"), workspace("b"), workspace("c")];
    const list = await mountWorkspaceList(workspaces);
    const onReorder = vi.fn();
    const onSelect = vi.fn();
    list.onReorder = onReorder;
    list.onSelect = onSelect;
    await list.updateComplete;
    stubWorkspaceDragGeometry(list);
    const row = rowFor(list, "c");
    workspacePointer(row, "pointerdown", 125);
    workspacePointer(row, "pointermove", 10);
    await list.updateComplete;
    workspacePointer(row, "pointerup", 10);
    row.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(onReorder).toHaveBeenCalledExactlyOnceWith(workspaces[2], workspaces[0], "before");
    expect(onSelect).not.toHaveBeenCalled();
    expect(list.workspaces).toBe(workspaces);
  });

  it("keeps a drag across status refreshes but cancels when the project scope changes", async () => {
    const list = await mountWorkspaceList([workspace("a"), workspace("b")]);
    list.onReorder = vi.fn();
    await list.updateComplete;
    stubWorkspaceDragGeometry(list);
    const row = rowFor(list, "b");
    workspacePointer(row, "pointerdown", 75);
    workspacePointer(row, "pointermove", 10);
    list.workspaces = list.workspaces.map((item) => ({ ...item }));
    list.statusSnapshot = machineStatusSnapshot({ workspaces: { a: { "core:working": true } } });
    await list.updateComplete;
    expect(list.shadowRoot?.querySelector(".list-drag-preview")).not.toBeNull();
    list.projectId = "another-project";
    await list.updateComplete;
    expect(list.shadowRoot?.querySelector(".list-drag-preview")).toBeNull();
    workspacePointer(row, "pointerup", 10);
    expect(list.onReorder).not.toHaveBeenCalled();
    list.onReorder = undefined;
    await list.updateComplete;
    expect(list.shadowRoot?.querySelector("[data-reorder-id]")).toBeNull();
  });
});

function stubWorkspaceDragGeometry(list: WorkspaceList): void {
  const body = list.shadowRoot?.querySelector(".list-body");
  if (body === null || body === undefined) throw new Error("Missing workspace scroll body");
  vi.spyOn(body, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 200, 150));
  list.shadowRoot?.querySelectorAll("[data-workspace-id]").forEach((row, index) => {
    vi.spyOn(row, "getBoundingClientRect").mockReturnValue(new DOMRect(0, index * 50, 200, 50));
  });
}

function workspacePointer(target: Element, type: string, clientY: number): void {
  target.dispatchEvent(new PointerEvent(type, { pointerId: 1, pointerType: "mouse", isPrimary: true, button: 0, clientX: 40, clientY, bubbles: true, composed: true }));
}

describe("workspace-list removal actions", () => {
  it("keeps output available after failure and lets the user retry without selecting the row", async () => {
    const target = workspace("feature", { isMain: false, removal: {
      actionLabel: "Delete workspace", confirmation: "Delete workspace?", precondition: "v1.token",
    } });
    const list = await mountWorkspaceList([target]);
    list.onSelect = vi.fn();
    list.onDelete = vi.fn();
    list.onViewRemovalOutput = vi.fn();
    list.workspaceRemovalStatuses = new Map([[target.id, "removing"]]);
    openMenu(list, target.label);
    await expectTrustLoaded(list, true);
    const row = rowFor(list, target.label);
    const remove = row.querySelector<HTMLButtonElement>(".workspace-menu-actions .danger");
    expect(remove?.disabled).toBe(true);

    list.workspaceRemovalStatuses = new Map([[target.id, "failed"]]);
    await list.updateComplete;
    expect(row.querySelector(".workspace-status[role=status]")?.textContent).toContain("failed");
    expect(remove?.disabled).toBe(false);
    const viewOutput = [...row.querySelectorAll<HTMLButtonElement>(".workspace-menu-actions button")]
      .find((button) => button.textContent === "View output");
    if (viewOutput === undefined) throw new Error("Expected an action to view removal output");
    viewOutput.click();
    await list.updateComplete;
    expect(list.onViewRemovalOutput).toHaveBeenCalledExactlyOnceWith(target);
    expect(list.onSelect).not.toHaveBeenCalled();
    expect(row.querySelector("[popover]")).toBeNull();
  });
  it("updates the open Git removal action live and preserves its callback target", async () => {
    const removable = workspace("review", { isMain: false, removal: {
      actionLabel: "Delete workspace", confirmation: "Raw Git fallback", precondition: "v1.token",
      localization: { kind: "gitWorktree", label: "review", path: "/repo/review" },
    } });
    const list = await mountWorkspaceList([removable]);
    const onDelete = vi.fn();
    list.onDelete = onDelete;
    openMenu(list, "review");
    await expectTrustLoaded(list, true);
    const action = list.shadowRoot?.querySelector<HTMLButtonElement>(".workspace-menu-actions .danger");
    expect(action?.textContent).toBe("Delete workspace");
    try {
      for (const language of ["en-XA", "ar-XB"]) {
        await localization.setPreferences({ language, formatLocale: "en" });
        await list.updateComplete;
        expect(action?.textContent).toBe(workspaceRemovalActionLabel(removable));
        expect(action?.title).toBe(workspaceRemovalActionLabel(removable));
        expect(action?.textContent).not.toBe("Delete workspace");
      }
      action?.click();
      expect(onDelete).toHaveBeenCalledExactlyOnceWith(removable);
      expect(list.workspaces[0]).toBe(removable);
    } finally {
      await localization.setPreferences({ language: "en", formatLocale: "en" });
    }
  });

  it("shows provider wording for neutral removal metadata and no removal action without it", async () => {
    const removable = workspace("neutral", {
      isMain: false,
      removal: {
        actionLabel: "Disconnect view",
        confirmation: "Disconnect this view without deleting files?",
        precondition: "removal-v1",
      },
    });
    const withoutRemoval = workspace("plain");
    const trust = vi.spyOn(trustApi, "workspaceTrust").mockImplementation((projectId, workspaceId, machineId) => {
      if (projectId === "project-1" && machineId === "local" && workspaceId === "neutral") {
        return Promise.resolve({ path: "/repo/neutral", decision: true, trusted: true });
      }
      if (projectId === "project-1" && machineId === "local" && workspaceId === "plain") {
        return Promise.resolve({ path: "/repo/plain", decision: false, trusted: false });
      }
      return Promise.reject(new Error(`Unexpected trust request: ${projectId}/${workspaceId}/${String(machineId)}`));
    });
    const onDelete = vi.fn();
    const list = new WorkspaceList();
    list.workspaces = [removable, withoutRemoval];
    list.onDelete = onDelete;
    document.body.append(list);
    await list.updateComplete;

    const toggles = list.shadowRoot?.querySelectorAll<HTMLButtonElement>(".action-menu-toggle");
    toggles?.[0]?.click();
    await expectTrustLoaded(list, true);

    const action = list.shadowRoot?.querySelector<HTMLButtonElement>(".workspace-menu-actions .danger");
    expect(action?.textContent).toBe("Disconnect view");
    expect(action?.title).toBe("Disconnect view");
    action?.click();
    expect(onDelete).toHaveBeenCalledWith(removable);
    await list.updateComplete;

    list.shadowRoot?.querySelectorAll<HTMLButtonElement>(".action-menu-toggle")[1]?.click();
    await expectTrustLoaded(list, false);
    expect(trust.mock.calls).toEqual([["project-1", "neutral", "local"], ["project-1", "plain", "local"]]);
    // Trust remains available even when there are no workspace actions.
    expect(list.shadowRoot?.querySelector(".workspace-menu-trust")).not.toBeNull();
    expect(list.shadowRoot?.querySelector(".workspace-menu-actions")).toBeNull();
  });
});

describe("workspace status indicator", () => {
  it("reads workspace status by workspace id", async () => {
    const list = await mountWorkspaceList(
      [workspace("ws-a"), workspace("ws-b")],
      machineStatusSnapshot({ workspaces: { "ws-b": { "core:unread": true } } }),
    );

    expect(unreadDot(rowFor(list, "ws-a"))).toBeNull();
    const dot = unreadDot(rowFor(list, "ws-b"));
    expect(dot).not.toBeNull();
    expect(dot?.getAttribute("title")).toBe("Unread sessions in this workspace");
  });

  it("clears the dot once a newer snapshot reports nothing unread", async () => {
    const list = await mountWorkspaceList([workspace("ws-a")], machineStatusSnapshot({ workspaces: { "ws-a": { "core:unread": true } } }));
    expect(list.shadowRoot?.querySelector(".activity-indicator.unread")).not.toBeNull();

    list.statusSnapshot = machineStatusSnapshot({ revision: 2 });
    await list.updateComplete;

    expect(list.shadowRoot?.querySelector(".activity-indicator.unread")).toBeNull();
  });

  it("wraps the work dot in an unread ring when the workspace is busy and unread", async () => {
    const list = await mountWorkspaceList(
      [workspace("ws-a")],
      machineStatusSnapshot({ workspaces: { "ws-a": { "core:terminal": true, "core:unread": true } } }),
    );

    const row = rowFor(list, "ws-a");
    const ring = row.querySelector(".unread-ring");
    expect(ring?.querySelector(".activity-indicator.terminal")).not.toBeNull();
    expect(ring?.getAttribute("title")).toBe("Unread sessions in this workspace · Workspace terminal active");
    expect(row.querySelector(".activity-indicator.unread")).toBeNull();
  });

  it("shows no indicator when the machine publishes no snapshot", async () => {
    const list = await mountWorkspaceList([workspace("ws-a")]);

    expect(rowFor(list, "ws-a").querySelector(".activity-indicator")).toBeNull();
  });

  it("still lights a row from a flag id this build does not know", async () => {
    const list = await mountWorkspaceList([workspace("ws-a")], machineStatusSnapshot({ workspaces: { "ws-a": { "core:future": true } } }));

    expect(rowFor(list, "ws-a").querySelector(".activity-indicator.session")).not.toBeNull();
  });
});

describe("workspace detail copy buttons", () => {
  it("copies the workspace path from the menu details and keeps the menu open", async () => {
    const writeText = stubClipboardWriteText(() => Promise.resolve());
    const trust = vi.spyOn(trustApi, "workspaceTrust").mockResolvedValue({ path: "/repo/ws-a", decision: true, trusted: true });
    const list = await mountWorkspaceList([workspace("ws-a")]);
    openMenu(list, "ws-a");
    await expectTrustLoaded(list, true);
    expect(trust.mock.calls).toEqual([["project-1", "ws-a", "local"]]);

    detailCopyButton(list, "Copy path").click();
    await vi.waitFor(() => { expect(writeText).toHaveBeenCalledWith("/repo/ws-a"); });
    await vi.waitFor(() => { expect(detailCopyButton(list, "Copied").textContent).toContain("✓"); });

    expect(list.shadowRoot?.querySelector(".workspace-menu-panel")).not.toBeNull();
  });

  it("copies the provider-authored workspace label without interpreting provider branch metadata", async () => {
    const writeText = stubClipboardWriteText(() => Promise.resolve());
    const listed = workspace("ws-a", {
      label: "review app",
      provider: {
        pluginId: "workspace-provider",
        capabilities: { remove: false },
        metadata: { branch: "feature-x" },
      },
    });
    const trust = vi.spyOn(trustApi, "workspaceTrust").mockResolvedValue({ path: "/repo/ws-a", decision: false, trusted: false });
    const list = await mountWorkspaceList([listed]);
    openMenu(list, "review app");
    await expectTrustLoaded(list, false);
    expect(trust.mock.calls).toEqual([["project-1", "ws-a", "local"]]);

    detailCopyButton(list, "Copy workspace label").click();
    await vi.waitFor(() => { expect(writeText).toHaveBeenCalledWith("review app"); });
    expect(list.shadowRoot?.querySelector(".workspace-detail-row dt")?.textContent).toBe("Workspace");
    expect(list.shadowRoot?.querySelector("[aria-label='Copy branch']")).toBeNull();
  });

  it("keeps the copy action unchanged when the clipboard write fails", async () => {
    const writeText = stubClipboardWriteText(() => Promise.reject(new Error("denied")));
    const trust = vi.spyOn(trustApi, "workspaceTrust").mockResolvedValue({ path: "/repo/ws-a", decision: true, trusted: true });
    const list = await mountWorkspaceList([workspace("ws-a")]);
    openMenu(list, "ws-a");
    await expectTrustLoaded(list, true);
    expect(trust.mock.calls).toEqual([["project-1", "ws-a", "local"]]);

    detailCopyButton(list, "Copy path").click();
    await vi.waitFor(() => { expect(writeText).toHaveBeenCalled(); });
    await new Promise((resolve) => { setTimeout(resolve, 0); });
    await list.updateComplete;

    expect(detailCopyButton(list, "Copy path")).toBeDefined();
    expect(list.shadowRoot?.querySelector(".workspace-menu-panel .detail-copy[aria-label='Copied']")).toBeNull();
  });
});

describe("workspace trust menu item", () => {
  it("puts the checkbox after its label and the documentation on a separate description line", async () => {
    const trustRequest = vi.spyOn(trustApi, "workspaceTrust").mockResolvedValue({ path: "/repo/ws-a", decision: true, trusted: true });
    const list = await mountWorkspaceList([workspace("ws-a")]);
    openMenu(list, "ws-a");
    await expectTrustLoaded(list, true);
    expect(trustRequest.mock.calls).toEqual([["project-1", "ws-a", "local"]]);

    const trust = list.shadowRoot?.querySelector(".workspace-menu-trust");
    const link = trust?.querySelector<HTMLAnchorElement>("a");
    expect(link).not.toBeNull();
    expect(link?.getAttribute("href")).toBe("https://pi.dev/docs/latest/security");
    expect(link?.getAttribute("target")).toBe("_blank");
    expect(link?.getAttribute("rel")).toBe("noreferrer");
    expect(link?.textContent).toBe("Learn about project trust");
    const label = trust?.querySelector<HTMLLabelElement>(".action-menu-checkbox");
    const checkbox = trustCheckbox(list);
    expect(label?.textContent.trim()).toBe("Trusted");
    expect(label?.lastElementChild).toBe(checkbox);
    expect(label?.htmlFor).toBe(checkbox.id);
    expect(label?.contains(link ?? null)).toBe(false);
    const description = trust?.querySelector(".action-menu-description");
    expect(description?.previousElementSibling).toBe(label);
    expect(description?.contains(link ?? null)).toBe(true);
    expect(checkbox.getAttribute("aria-describedby")).toBe(description?.id);
    expect(trust?.textContent).not.toContain(".pi settings");
    // The obsolete Pi CLI / respectProjectTrust clause must not survive in any wording.
    expect(trust?.textContent).not.toMatch(/Pi CLI/i);
    expect(trust?.textContent).not.toMatch(/respectProjectTrust/);
  });

  it("disables the checkbox while saving, restores failed changes, and keeps the menu open", async () => {
    let rejectSave: (error: Error) => void = () => { throw new Error("Save not started"); };
    const saving = new Promise<WorkspaceTrustResponse>((_resolve, reject) => { rejectSave = reject; });
    const save = vi.spyOn(trustApi, "setWorkspaceTrust").mockReturnValueOnce(saving);
    const list = await mountWorkspaceList([workspace("ws-a")]);
    list.onSelect = vi.fn();
    openMenu(list, "ws-a");
    await expectTrustLoaded(list, true);
    const checkbox = trustCheckbox(list);
    expect(checkbox.checked).toBe(true);
    expect(checkbox.disabled).toBe(false);
    expect(checkbox.closest(".ui-menu-item")?.getAttribute("data-busy")).toBe("false");
    checkbox.click();
    await list.updateComplete;
    expect(save).toHaveBeenCalledWith("project-1", "ws-a", false, "local");
    expect(checkbox.disabled).toBe(true);
    expect(checkbox.closest(".ui-menu-item")?.getAttribute("data-busy")).toBe("true");
    rejectSave(new Error("Cannot save trust"));
    await saving.catch(() => undefined);
    await list.updateComplete;
    expect(checkbox.disabled).toBe(false);
    expect(checkbox.checked).toBe(true);
    expect(checkbox.closest(".ui-menu-item")?.getAttribute("data-busy")).toBe("false");
    const error = list.shadowRoot?.querySelector('[role="alert"]');
    expect(error?.textContent).toBe("Cannot save trust");
    expect(checkbox.getAttribute("aria-describedby")).toContain(error?.id);
    expect(list.onSelect).not.toHaveBeenCalled();
    expect(list.shadowRoot?.querySelector(".workspace-menu-panel")).not.toBeNull();
  });
});

async function expectTrustLoaded(list: WorkspaceList, trusted: boolean): Promise<void> {
  await vi.waitFor(async () => {
    await list.updateComplete;
    const checkbox = trustCheckbox(list);
    expect(checkbox.disabled).toBe(false);
    expect(checkbox.checked).toBe(trusted);
    expect(list.shadowRoot?.querySelector('.workspace-menu-trust [role="alert"]')).toBeNull();
  });
}

function trustCheckbox(list: WorkspaceList): HTMLInputElement {
  const checkbox = list.shadowRoot?.querySelector<HTMLInputElement>('.workspace-menu-trust input[type="checkbox"]');
  if (!checkbox) throw new Error("Missing trust checkbox");
  return checkbox;
}

function openMenu(list: WorkspaceList, workspaceLabel: string): void {
  const toggle = rowFor(list, workspaceLabel).querySelector<HTMLButtonElement>(".action-menu-toggle");
  if (toggle === null) throw new Error(`Expected a menu toggle for ${workspaceLabel}`);
  toggle.click();
}

function detailCopyButton(list: WorkspaceList, label: string): HTMLButtonElement {
  const buttons = [...(list.shadowRoot?.querySelectorAll<HTMLButtonElement>(".workspace-menu-panel .detail-copy") ?? [])];
  const button = buttons.find((candidate) => candidate.getAttribute("aria-label") === label);
  if (button === undefined) throw new Error(`Expected a detail copy button labeled ${label}`);
  return button;
}

function stubClipboardWriteText(writeText: (text: string) => Promise<void>): Mock<(text: string) => Promise<void>> {
  const mock = vi.fn<(text: string) => Promise<void>>(writeText);
  const secureContext = Object.getOwnPropertyDescriptor(window, "isSecureContext");
  const clipboard = Object.getOwnPropertyDescriptor(window.navigator, "clipboard");
  Object.defineProperty(window, "isSecureContext", { value: true, configurable: true });
  Object.defineProperty(window.navigator, "clipboard", { value: { writeText: mock }, configurable: true });
  restoreClipboardStub = () => {
    restoreStubbedProperty(window, "isSecureContext", secureContext);
    restoreStubbedProperty(window.navigator, "clipboard", clipboard);
  };
  return mock;
}

function restoreStubbedProperty(target: object, key: string, descriptor: PropertyDescriptor | undefined): void {
  if (descriptor === undefined) {
    Reflect.deleteProperty(target, key);
    return;
  }
  Object.defineProperty(target, key, descriptor);
}

async function mountWorkspaceList(workspaces: Workspace[], statusSnapshot?: MachineStatusSnapshot): Promise<WorkspaceList> {
  const list = new WorkspaceList();
  list.workspaces = workspaces;
  list.statusSnapshot = statusSnapshot;
  document.body.append(list);
  await list.updateComplete;
  return list;
}

function rowFor(list: WorkspaceList, workspaceLabel: string): Element {
  const rows = [...(list.shadowRoot?.querySelectorAll(".workspace-row") ?? [])];
  const row = rows.find((candidate) => {
    const label = candidate.querySelector(".workspace-primary-label")?.textContent;
    return label === workspaceLabel || label === `${workspaceLabel} · main`;
  });
  if (row === undefined) throw new Error(`Expected a workspace row for ${workspaceLabel}`);
  return row;
}

function unreadDot(row: Element): Element | null {
  return row.querySelector(".activity-indicator.unread");
}

function workspace(id: string, patch: Partial<Workspace> = {}): Workspace {
  return { id, projectId: "project-1", path: `/repo/${id}`, label: id, isMain: true, effectiveConfig: {}, ...patch };
}

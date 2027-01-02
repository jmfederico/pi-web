// @vitest-environment happy-dom
import { installNativeDialogFake } from "./nativeDialog.testSupport";
installNativeDialogFake();

import { render } from "lit";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Machine, SessionInfo, Workspace } from "../api";
import { initialAppState, type AppState } from "../appState";
import { AppShellController } from "../appShell/appShellController";
import { SessionController } from "../controllers/sessionController";
import { AuthDialog } from "./AuthDialog";
import { ChatView } from "./ChatView";
import { ModalSurface } from "./ModalSurface";
import { NotificationArea } from "./NotificationArea";
import { registerTransientPopup } from "./popupScope";
import { PiWebApp } from "./PiWebApp";
import { PromptEditor } from "./PromptEditor";
import type { TranscriptImage } from "./TranscriptImage";
import { settleImage } from "./imagePresentation.testSupport";

const IMAGE_DATA = "iVBORw0KGgo=";

afterEach(() => {
  document.body.replaceChildren();
  localStorage.clear();
  sessionStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("PiWebApp global shortcut modality boundary", () => {
  it("runs a global shortcut when the application has no rendered modal", async () => {
    const app = new PiWebApp();
    await waitForBuiltInPlugins(app);
    const target = appendKeyTarget();
    const targetKeyDown = vi.fn();
    target.addEventListener("keydown", targetKeyDown);

    const event = dispatchShortcutThroughApp(app, target, { key: "k", metaKey: true });

    expect(actionPaletteIsOpen(app)).toBe(true);
    expect(event.defaultPrevented).toBe(true);
    expect(targetKeyDown).not.toHaveBeenCalled();
  });

  it("opens Chat with an assigned shortcut even without a selected session", async () => {
    const app = new PiWebApp();
    await waitForBuiltInPlugins(app);
    Reflect.set(app, "shortcutConfig", { "core:view.chat": "mod+shift+c" });
    setAppState(app, { mainView: "navigation" });
    dispatchShortcutThroughApp(app, appendKeyTarget(), { key: "C", ctrlKey: true, shiftKey: true });
    expect(Reflect.get(app, "state")).toMatchObject({ mainView: "chat" });
    const restore: unknown = Reflect.get(app, "routeRestoreSeq");
    dispatchShortcutThroughApp(app, appendKeyTarget(), { key: "C", ctrlKey: true, shiftKey: true });
    expect(Reflect.get(app, "routeRestoreSeq")).toBe(restore);

    const shell: unknown = Reflect.get(app, "appShell");
    if (!(shell instanceof AppShellController)) throw new Error("Expected app shell");
    window.history.replaceState(null, "", "/app?view=unknown");
    shell.isMobileNavigationLayout = true;
    dispatchShortcutThroughApp(app, appendKeyTarget(), { key: "C", ctrlKey: true, shiftKey: true });
    expect(new URL(window.location.href).searchParams.get("view")).toBe("chat");
  });

  it("restores the selected archived session with an assigned shortcut, but not a current session", async () => {
    const app = new PiWebApp();
    await waitForBuiltInPlugins(app);
    Reflect.set(app, "shortcutConfig", { "core:session.restore": "mod+shift+r" });
    const target = appendKeyTarget();
    const press = () => dispatchShortcutThroughApp(app, target, { key: "R", ctrlKey: true, shiftKey: true });
    const current: SessionInfo = { ...session("current"), persisted: true };
    const archived: SessionInfo = { ...session("archived"), archived: true };
    const sessions = [current, archived];
    const restore = vi.spyOn(SessionController.prototype, "restoreSession").mockResolvedValue(undefined);

    setAppState(app, { selectedSession: current, sessions });
    expect(press().defaultPrevented).toBe(false);
    expect(restore).not.toHaveBeenCalled();

    setAppState(app, { selectedSession: archived, sessions });
    expect(press().defaultPrevented).toBe(true);
    await vi.waitFor(() => { expect(restore).toHaveBeenCalledExactlyOnceWith(archived); });
  });

  it.each([false, true])("archives only the selected session without confirmation when it has no unarchived descendants (archived child: %s)", async (hasArchivedChild) => {
    const app = new PiWebApp();
    await waitForBuiltInPlugins(app);
    Reflect.set(app, "shortcutConfig", { "core:session.archive-with-descendants": "mod+shift+a" });
    const target = appendKeyTarget();
    const parent: SessionInfo = { ...session("parent"), persisted: true };
    const archivedChild: SessionInfo = { ...session("child"), parentSessionPath: parent.path, archived: true };
    const archive = vi.spyOn(SessionController.prototype, "archiveSession").mockResolvedValue();
    const confirmArchive = vi.fn(() => false);
    vi.stubGlobal("confirm", confirmArchive);

    setAppState(app, { selectedSession: parent, sessions: hasArchivedChild ? [parent, archivedChild] : [parent] });
    expect(dispatchShortcutThroughApp(app, target, { key: "A", ctrlKey: true, shiftKey: true }).defaultPrevented).toBe(true);
    expect(archive).toHaveBeenCalledExactlyOnceWith(parent);
    expect(confirmArchive).not.toHaveBeenCalled();
  });

  it.each([false, true])("requires confirmation to archive descendants with the assigned shortcut (archives deferred: %s)", async (deferred) => {
    const app = new PiWebApp();
    await waitForBuiltInPlugins(app);
    Reflect.set(app, "shortcutConfig", { "core:session.archive-with-descendants": "mod+shift+a" });
    const target = appendKeyTarget();
    const press = () => dispatchShortcutThroughApp(app, target, { key: "A", ctrlKey: true, shiftKey: true });
    const parent: SessionInfo = { ...session("parent"), persisted: true };
    const archivedChild: SessionInfo = { ...session("child"), parentSessionPath: parent.path, archived: true };
    const grandchild: SessionInfo = { ...session("grandchild"), parentSessionPath: archivedChild.path, agentSubsession: true, persisted: true };
    const sessions = deferred ? [parent, { ...grandchild, archiveTreeParentPath: parent.path }] : [parent, archivedChild, grandchild];
    const archive = vi.spyOn(SessionController.prototype, "archiveSessionWithDescendants").mockResolvedValue();
    const confirmArchive = vi.fn(() => false);
    vi.stubGlobal("confirm", confirmArchive);

    setAppState(app, { selectedSession: { ...parent, persisted: false }, sessions });
    expect(press().defaultPrevented).toBe(false);
    expect(confirmArchive).not.toHaveBeenCalled();

    setAppState(app, { selectedSession: parent, sessions });
    expect(press().defaultPrevented).toBe(true);
    expect(confirmArchive).toHaveBeenCalledOnce();
    expect(archive).not.toHaveBeenCalled();

    confirmArchive.mockReturnValue(true);
    expect(press().defaultPrevented).toBe(true);
    expect(archive).toHaveBeenCalledExactlyOnceWith(parent);
  });

  it("defers Escape to a popup even when an app action uses that shortcut", async () => {
    const app = new PiWebApp();
    await waitForBuiltInPlugins(app);
    Reflect.set(app, "shortcutConfig", { "core:actions.show": "escape" });
    const target = appendKeyTarget();
    const unregister = registerTransientPopup(target, vi.fn());
    try {
      const event = dispatchShortcutThroughApp(app, target, { key: "Escape" });
      expect(actionPaletteIsOpen(app)).toBe(false);
      expect(event.defaultPrevented).toBe(false);
    } finally { unregister(); }
    dispatchShortcutThroughApp(app, target, { key: "Escape" });
    expect(actionPaletteIsOpen(app)).toBe(true);
  });

  it("lets a composer send binding override an app shortcut only inside the editor", async () => {
    const app = new PiWebApp();
    await waitForBuiltInPlugins(app);
    const editor = new PromptEditor();
    editor.shortcuts = { "composer.send.desktop": "mod+k", "composer.send.mobile": "mod+k" };
    editor.onSend = vi.fn();
    document.body.append(editor);
    await editor.updateComplete;
    Object.defineProperty(app, "promptEditor", { configurable: true, value: editor });
    editor.replaceText("Hello");
    const target = requiredElement(editor.view?.contentDOM, "composer input");

    dispatchShortcutThroughApp(app, target);
    expect(editor.onSend).toHaveBeenCalledOnce();
    expect(actionPaletteIsOpen(app)).toBe(false);
    dispatchShortcutThroughApp(app, target); // Empty composer still owns the combination.
    expect(actionPaletteIsOpen(app)).toBe(false);

    dispatchShortcutThroughApp(app, appendKeyTarget());
    expect(actionPaletteIsOpen(app)).toBe(true);
  });

  it("leaves capture-phase keyboard handling with a rendered shared modal", async () => {
    const app = new PiWebApp();
    const target = await openAuthenticationDialog(app);
    const targetKeyDown = vi.fn();
    target.addEventListener("keydown", targetKeyDown);

    const event = dispatchShortcutThroughApp(app, target);

    expect(actionPaletteIsOpen(app)).toBe(false);
    expect(event.defaultPrevented).toBe(false);
    expect(targetKeyDown).toHaveBeenCalledOnce();
  });

  it.each([
    { name: "native image zoom", open: openImageZoom },
    { name: "composed native dialog", open: openComposedNativeDialog },
  ])("leaves capture-phase keyboard handling with the $name", async ({ open }) => {
    const app = new PiWebApp();
    const target = await open(app);
    const targetKeyDown = vi.fn();
    target.addEventListener("keydown", targetKeyDown);

    const event = dispatchShortcutThroughApp(app, target);

    expect(actionPaletteIsOpen(app)).toBe(false);
    expect(event.defaultPrevented).toBe(false);
    expect(targetKeyDown).toHaveBeenCalledOnce();
  });

  it.each([
    ["core:session.copy-id", "session / ?"],
    ["core:session.copy-link", { machine: "remote / ?", session: "session / ?", view: "chat" }],
    ["core:workspace.copy-id", "workspace-1"],
    ["core:workspace.copy-path", "/repo/selected workspace"],
  ] as const)("copies the selected value with %s only after a shortcut is assigned", async (id, expected) => {
    vi.useFakeTimers();
    const writeText = stubClipboard();
    const app = new PiWebApp();
    await waitForBuiltInPlugins(app);
    const target = appendKeyTarget();
    const press = () => dispatchShortcutThroughApp(app, target, { key: "B", ctrlKey: true, shiftKey: true });
    Reflect.set(app, "shortcutConfig", { [id]: "mod+shift+b" });
    expect(press().defaultPrevented).toBe(false);
    expect(writeText).not.toHaveBeenCalled();

    const selectedSession = { ...session("session / ?"), archived: true };
    const selectedWorkspace: Workspace = { id: "workspace-1", projectId: "project-1", path: "/repo/selected workspace", label: "Selected workspace", isMain: true, effectiveConfig: {} };
    const selectedMachine: Machine = { id: "remote / ?", kind: "remote", name: "Remote", createdAt: "now", updatedAt: "now" };
    setAppState(app, { selectedMachine, selectedSession, selectedWorkspace, sessions: [session("other"), selectedSession] });
    Reflect.set(app, "shortcutConfig", {});
    expect(press().defaultPrevented).toBe(false);
    expect(writeText).not.toHaveBeenCalled();
    Reflect.set(app, "shortcutConfig", { [id]: "mod+shift+b" });
    expect(press().defaultPrevented).toBe(true);
    expect(writeText).toHaveBeenCalledOnce();
    const [text] = requiredElement(writeText.mock.calls[0], "clipboard write");
    if (typeof expected === "string") expect(text).toBe(expected);
    else expect(Object.fromEntries(new URL(text).searchParams)).toEqual(expected);
    await vi.advanceTimersByTimeAsync(0);
    const area = renderCopyNotifications(app);
    await area.updateComplete;
    expect(area.shadowRoot?.querySelector(".notification-message")?.textContent).toBe("Copied");
  });

  it("does not copy links to unsaved sessions or IDs from pending creation", async () => {
    const writeText = stubClipboard();
    const app = new PiWebApp();
    await waitForBuiltInPlugins(app);
    const target = appendKeyTarget();
    Reflect.set(app, "shortcutConfig", { "core:session.copy-link": "mod+shift+l", "core:session.copy-id": "mod+shift+i" });
    setAppState(app, { selectedSession: { ...session("unsaved"), persisted: false } });
    expect(dispatchShortcutThroughApp(app, target, { key: "L", ctrlKey: true, shiftKey: true }).defaultPrevented).toBe(false);
    setAppState(app, { selectedSession: session("creating:pending") });
    expect(dispatchShortcutThroughApp(app, target, { key: "I", ctrlKey: true, shiftKey: true }).defaultPrevented).toBe(false);
    expect(writeText).not.toHaveBeenCalled();
  });

  it("reports a failed shortcut copy in the shared notification area", async () => {
    vi.useFakeTimers();
    const writeText = stubClipboard();
    writeText.mockRejectedValue(new Error("Clipboard denied"));
    const app = new PiWebApp();
    await waitForBuiltInPlugins(app);
    Reflect.set(app, "shortcutConfig", { "core:session.copy-id": "mod+shift+i" });
    setAppState(app, { selectedSession: session("saved") });
    dispatchShortcutThroughApp(app, appendKeyTarget(), { key: "I", ctrlKey: true, shiftKey: true });
    await vi.advanceTimersByTimeAsync(0);
    const area = renderCopyNotifications(app);
    await area.updateComplete;
    expect(area.shadowRoot?.querySelector(".notification-row.error .notification-message")?.textContent).toBe("Could not copy to the clipboard. Try again.");
  });

  it("does not suppress shortcuts for session-scoped state that cannot render", async () => {
    const app = new PiWebApp();
    await waitForBuiltInPlugins(app);
    setAppState(app, { modelDialog: { instanceId: 1, origin: { machineId: "local", sessionId: "session-1", cwd: "/repo" }, title: "Select model", options: [], catalog: [] } });
    const target = appendKeyTarget();

    const event = dispatchShortcutThroughApp(app, target);

    expect(actionPaletteIsOpen(app)).toBe(true);
    expect(event.defaultPrevented).toBe(true);
  });

  it("does not automatically focus the prompt while a rendered modal remains open", async () => {
    const app = new PiWebApp();
    const appShell: unknown = Reflect.get(app, "appShell");
    if (!isAutoFocusAppShell(appShell)) throw new Error("PiWebApp shell was unavailable");
    vi.spyOn(appShell, "shouldAutoFocusPrompt").mockReturnValue(true);

    expect(appShouldAutoFocusPrompt(app)).toBe(true);
    await openAuthenticationDialog(app);

    expect(appShouldAutoFocusPrompt(app)).toBe(false);
  });

  it("does not turn focus restoration into navigation when Chat is hidden", () => {
    const app = new PiWebApp();
    const shell: unknown = Reflect.get(app, "appShell");
    if (!(shell instanceof AppShellController)) throw new Error("Expected app shell");
    shell.isMobileNavigationLayout = true;
    shell.isDesktopSideBySideLayout = false;
    window.history.replaceState(null, "", "/app?view=navigation");
    const selectedSession = session("session-hidden-chat");
    setAppState(app, { mainView: "navigation", selectedSession, sessions: [selectedSession] });
    const before = window.location.href;
    const focus = vi.spyOn(HTMLElement.prototype, "focus");

    focusChatComposer(app);

    expect(window.location.href).toBe(before);
    expect(Reflect.get(app, "state")).toMatchObject({ mainView: "navigation" });
    expect(focus).not.toHaveBeenCalled();
  });
});

type AppKeyDownHandler = (event: KeyboardEvent) => void;
type FocusChatComposer = (this: PiWebApp) => void;

interface AutoFocusAppShell {
  shouldAutoFocusPrompt: () => boolean;
}

async function waitForBuiltInPlugins(app: PiWebApp): Promise<void> {
  const ready: unknown = Reflect.get(app, "builtInPluginsReady");
  if (!(ready instanceof Promise)) throw new Error("PiWebApp built-in plugin readiness was unavailable");
  await ready;
}

function dispatchShortcutThroughApp(app: PiWebApp, target: HTMLElement, init: KeyboardEventInit = { key: "k", ctrlKey: true }): KeyboardEvent {
  const handler: unknown = Reflect.get(app, "onKeyDown");
  if (!isAppKeyDownHandler(handler)) throw new Error("PiWebApp shortcut handler was unavailable");
  window.addEventListener("keydown", handler, { capture: true });
  const event = new KeyboardEvent("keydown", {
    ...init,
    bubbles: true,
    cancelable: true,
    composed: true,
  });
  try {
    target.dispatchEvent(event);
  } finally {
    window.removeEventListener("keydown", handler, { capture: true });
  }
  return event;
}

async function openAuthenticationDialog(app: PiWebApp): Promise<HTMLElement> {
  setAppState(app, { authDialog: { step: "method", machineId: "local" } });
  const container = renderApp(app);
  const dialog = requiredElement(container.querySelector<AuthDialog>("auth-dialog"), "authentication dialog");
  await dialog.updateComplete;
  const surface = requiredElement(dialog.shadowRoot?.querySelector<ModalSurface>("modal-surface"), "authentication modal surface");
  await surface.updateComplete;
  return requiredElement(dialog.shadowRoot?.querySelector<HTMLElement>("button[aria-label='Close']"), "authentication close button");
}

async function openImageZoom(app: PiWebApp): Promise<HTMLElement> {
  await waitForBuiltInPlugins(app);
  const selectedSession = session("session-image");
  setAppState(app, {
    selectedSession,
    sessions: [selectedSession],
    mainView: "chat",
    messages: [{ role: "user", parts: [{ type: "image", mimeType: "image/png", data: IMAGE_DATA }] }],
  });
  const container = renderApp(app);
  const view = requiredElement(container.querySelector<ChatView>("chat-view"), "chat view");
  await view.updateComplete;
  expect(view.sessionCwd).toBe(selectedSession.cwd);
  const transcript = requiredElement(view.renderRoot.querySelector<TranscriptImage>("pi-web-transcript-image"), "transcript image");
  const presentation = await settleImage(transcript);
  const image = requiredElement(presentation.renderRoot.querySelector<HTMLButtonElement>(".image-button"), "image trigger");
  image.focus();
  image.click();
  await view.updateComplete;
  const gallery = requiredElement(view.renderRoot.querySelector("pi-web-image-gallery-dialog"), "image gallery");
  const dialog = requiredElement(gallery.shadowRoot?.querySelector<HTMLDialogElement>("dialog.image-zoom"), "image zoom dialog");
  expect(dialog.open).toBe(true);
  return requiredElement(dialog.querySelector<HTMLElement>(".image-zoom-close"), "image zoom close button");
}

function openComposedNativeDialog(): Promise<HTMLElement> {
  const host = document.createElement("div");
  const root = host.attachShadow({ mode: "open" });
  const dialog = document.createElement("dialog");
  const button = document.createElement("button");
  button.textContent = "Plugin modal action";
  dialog.append(button);
  root.append(dialog);
  document.body.append(host);
  dialog.showModal();
  button.focus();
  return Promise.resolve(button);
}

function renderApp(app: PiWebApp): HTMLDivElement {
  const container = document.createElement("div");
  document.body.append(container);
  render(app.render(), container);
  return container;
}

function renderCopyNotifications(app: PiWebApp): NotificationArea {
  const area = renderApp(app).querySelector("notification-area");
  if (!(area instanceof NotificationArea)) throw new Error("Missing notification area");
  return area;
}

function stubClipboard() {
  vi.stubGlobal("isSecureContext", true);
  return vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
}

function focusChatComposer(app: PiWebApp): void {
  const method: unknown = Reflect.get(app, "focusChatComposer");
  if (!isFocusChatComposer(method)) throw new Error("PiWebApp prompt focus boundary was unavailable");
  Reflect.apply(method, app, []);
}

function isFocusChatComposer(value: unknown): value is FocusChatComposer {
  return typeof value === "function";
}

function isAppKeyDownHandler(value: unknown): value is AppKeyDownHandler {
  return typeof value === "function";
}

function isAutoFocusAppShell(value: unknown): value is AutoFocusAppShell {
  return typeof value === "object" && value !== null && "shouldAutoFocusPrompt" in value
    && typeof value.shouldAutoFocusPrompt === "function";
}

function appShouldAutoFocusPrompt(app: PiWebApp): boolean {
  const decision: unknown = Reflect.get(app, "shouldAutoFocusPrompt");
  if (typeof decision !== "function") throw new Error("PiWebApp auto-focus decision was unavailable");
  const result: unknown = Reflect.apply(decision, app, []);
  if (typeof result !== "boolean") throw new Error("PiWebApp auto-focus decision was invalid");
  return result;
}

function actionPaletteIsOpen(app: PiWebApp): boolean {
  const state: unknown = Reflect.get(app, "state");
  if (typeof state !== "object" || state === null || !("actionPaletteOpen" in state) || typeof state.actionPaletteOpen !== "boolean") {
    throw new Error("PiWebApp action-palette state was unavailable");
  }
  return state.actionPaletteOpen;
}

function setAppState(app: PiWebApp, patch: Partial<AppState>): void {
  const selection = patch.selectedSession === undefined ? {} : {
    selectedMachine: { id: "local", kind: "local", name: "Local", createdAt: "now", updatedAt: "now" },
    selectedWorkspace: { id: "workspace", projectId: "project", path: patch.selectedSession.cwd, label: "main", isMain: true, effectiveConfig: {} },
  } satisfies Partial<AppState>;
  if (!Reflect.set(app, "state", { ...initialAppState(), ...selection, ...patch })) throw new Error("Could not set PiWebApp state");
}

function appendKeyTarget(): HTMLButtonElement {
  const button = document.createElement("button");
  button.textContent = "Modal action";
  document.body.append(button);
  return button;
}

function requiredElement<T>(value: T | null | undefined, label: string): T {
  if (value === null || value === undefined) throw new Error(`Expected ${label}`);
  return value;
}

function session(id: string): SessionInfo {
  return {
    id,
    cwd: "/repo",
    path: `/repo/${id}.jsonl`,
    created: "2026-07-20T00:00:00.000Z",
    modified: "2026-07-20T00:00:00.000Z",
    messageCount: 1,
    firstMessage: id,
  };
}

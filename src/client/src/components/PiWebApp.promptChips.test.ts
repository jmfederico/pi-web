// @vitest-environment happy-dom
import { html, render } from "lit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ComposerModelControlContextV6, PiWebPluginV6, PluginCallbackHelpers, PluginPromptEditor, PluginRuntimeContextV6 } from "../../../plugin-api";
import { api, workspacesApi, type Machine, type SessionInfo, type SessionStatus, type Workspace } from "../api";
import { initialAppState, type AppState } from "../appState";
import { SessionController } from "../controllers/sessionController";
import { adaptPublicPlugin } from "../plugins/publicContext";
import { loadExternalPlugins } from "../plugins/external";
import { PluginRegistry } from "../plugins/registry";
import { availableDisplayedMessageActions } from "../plugins/messageActions";
import type { ApplicationPanelContext, PluginRuntimeContext, WorkspacePanelContext } from "../plugins/types";
import { SessionList } from "./SessionList";
import { WorkspaceList } from "./WorkspaceList";
import { ChatView } from "./ChatView";
import { FormattedText } from "./FormattedText";
import { ContentRendererHost } from "./ContentRendererHost";
import { FilePreviewerHost } from "./FilePreviewerHost";
import { settleDeferredContent, useDeferredContent } from "../formatting/deferredContent.testSupport";
import { PiWebApp } from "./PiWebApp";
import { PromptEditor } from "./PromptEditor";
import { WorkspacePanel } from "./WorkspacePanel";

const session: SessionInfo = { id: "conversation", cwd: "/repo", path: "/repo/session.jsonl", created: "now", modified: "now", messageCount: 1, firstMessage: "Hi" };
const workspace: Workspace = { id: "workspace", projectId: "project", path: "/repo", label: "Main", isMain: true, effectiveConfig: {} };
const local: Machine = { id: "local", name: "Local", kind: "local", createdAt: "now", updatedAt: "now" };
const remote: Machine = { ...local, id: "remote", name: "Remote", kind: "remote" };
const registries: PluginRegistry[] = [];
useDeferredContent();

beforeEach(() => {
  vi.spyOn(api, "commands").mockResolvedValue([]);
});

afterEach(async () => {
  for (const registry of registries.splice(0)) await registry.dispose();
  document.body.replaceChildren();
  localStorage.clear();
  sessionStorage.clear();
  vi.restoreAllMocks();
});

/** Render the real app template without starting unrelated bootstrap/network loops. */
async function composerHost(withModel = false) {
  const app = new PiWebApp();
  const registry = field(app, "plugins", PluginRegistry);
  registries.push(registry);
  await registry.registerBatch([]);
  const controller = field(app, "sessions", SessionController);
  const modes: unknown = Reflect.get(app, "verifiedPluginModeByMachine");
  if (!(modes instanceof Map)) throw new Error("Plugin lifecycle modes unavailable");
  modes.set("local", "recovery-disabled");
  modes.set("remote", "recovery-disabled");
  const status = (selectedSession: SessionInfo): SessionStatus | undefined => withModel ? {
    sessionId: selectedSession.id, model: { provider: "test", id: "model" },
    isStreaming: false, isCompacting: false, isBashRunning: false, pendingMessageCount: 0, queuedMessages: [],
    tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }, cost: 0,
  } : undefined;
  const project = { id: workspace.projectId, name: "Repository", path: workspace.path, createdAt: "now" };
  let state: AppState = { ...initialAppState(), machines: [local, remote], selectedMachine: local, selectedProject: project, selectedWorkspace: workspace, selectedSession: session, sessions: [session], status: status(session) };
  Reflect.set(app, "state", state);
  const host = document.createElement("div");
  document.body.append(host);
  const refresh = async () => {
    render(app.render(), host);
    const editor = host.querySelector("prompt-editor");
    if (!(editor instanceof PromptEditor)) throw new Error("Composer not rendered");
    Object.defineProperty(app, "promptEditor", { configurable: true, value: editor });
    await editor.updateComplete;
    return editor;
  };
  const select = async (machine: Machine, selectedSession: SessionInfo = session) => {
    state = { ...state, selectedMachine: machine, selectedSession, status: status(selectedSession) };
    Reflect.set(app, "state", state);
    return refresh();
  };
  const pluginPrompt = async (id: string) => {
    let prompt: PluginPromptEditor | undefined;
    await registry.register({ id, plugin: adaptPublicPlugin({ apiVersion: 4, name: id, activate: () => ({ contributions: {
      actions: [{ id: "capture", title: id, run: (context) => { prompt = context.prompt; } }],
      applicationPanels: [{ id: "application", title: id, render: (context) => { prompt = context.prompt; return html`Panel`; } }],
      workspacePanels: [{ id: "workspace", title: id, render: (context) => { prompt = context.prompt; return html`Panel`; } }],
    } }) }) });
    const context = contextFrom(app, "createPluginRuntimeContext", isRuntimeContext);
    await registry.getActions(context).find((action) => action.pluginId === id)?.run();
    if (prompt === undefined) throw new Error("Enabled plugin did not receive its prompt facade");
    return { prompt, captured: () => prompt };
  };
  const sendApi = (prompt: typeof api.prompt, extra: Partial<typeof api> = {}) => {
    Reflect.set(controller, "api", { ...api, ...extra, prompt });
  };
  const remount = async () => {
    render(null, host);
    return refresh();
  };
  const registerExternal = async (id: string, plugin: PiWebPluginV6) => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(JSON.stringify({
      lifecycleVersion: 2, terminalMode: "recovery-disabled",
      plugins: [{ id, module: `./${id}.js`, scope: "local" }],
    })));
    const registrations = await loadExternalPlugins(undefined, { moduleLoader: () => Promise.resolve({ default: plugin }) });
    expect((await registry.registerBatch(registrations.registrations)).failures).toEqual([]);
  };
  return { app, registry, refresh, select, pluginPrompt, sendApi, remount, root: host, registerExternal };
}

describe("plugin context → composer → server submission", () => {
  it("binds v6 composer helpers to the owning draft and workspace, then revokes them on a switch", async () => {
    const host = await composerHost(true);
    const tree = vi.spyOn(workspacesApi, "workspaceTree").mockResolvedValue({
      path: "", entries: [], truncated: false, scannedAt: "now",
    });
    let mounted: ComposerModelControlContextV6 | undefined;
    const plugin: PiWebPluginV6 = {
      apiVersion: 6, name: "Notes",
      activate: () => ({ contributions: { composerModelControls: [{
        id: "note",
        create(context) {
          mounted = context;
          const control = document.createElement("button");
          control.id = "add-note";
          control.addEventListener("click", () => {
            context.helpers.prompt.insertText("Draft text");
            context.helpers.prompt.setChip({ id: "note", label: "Note", text: "Staged context" });
          }, { signal: context.helpers.signal });
          return control;
        },
      }] } }),
    };
    await host.registerExternal("notes", plugin);

    const editor = await host.refresh();
    if (mounted === undefined) throw new Error("Missing mounted v6 composer control");
    const { files, machine, prompt, signal, target } = mounted.helpers;
    expect(target).toEqual({ machineId: "local", projectId: workspace.projectId, workspaceId: workspace.id, sessionId: session.id });
    expect(machine.catalog.machineId).toBe("local");
    editor.shadowRoot?.querySelector<HTMLButtonElement>("#add-note")?.click();
    expect(prompt.getText()).toBe("Draft text");
    expect(host.registry.promptChips.list({ machineId: "local", sessionId: session.id })).toHaveLength(1);
    await files.listFiles("");
    expect(tree).toHaveBeenCalledWith(workspace.projectId, workspace.id, "", "local", { signal });

    const next = host.select(local, { ...session, id: "other" });
    expect(() => { prompt.insertText("Late result"); }).toThrow();
    const nextEditor = await next;
    expect(signal.aborted).toBe(true);
    await expect(files.listFiles("")).rejects.toMatchObject({ name: "AbortError" });
    expect(nextEditor.view?.state.doc.toString()).toBe("");
    expect(tree).toHaveBeenCalledTimes(1);
    expect(host.registry.promptChips.list({ machineId: "local", sessionId: session.id })).toHaveLength(1);
  });

  it("scopes panel observers separately from background work and publishes only the target workspace's resources", async () => {
    const host = await composerHost(true);
    let mounted: PluginCallbackHelpers | undefined;
    await host.registerExternal("observer", { apiVersion: 6, name: "Observer", activate: () => ({ contributions: {
      workspacePanels: [{ id: "watch", title: "Watch", render({ helpers }) { mounted = helpers; return html`Watch`; } }],
    } }) });
    await host.refresh();
    const panel = host.root.querySelector("workspace-panel");
    if (!(panel instanceof WorkspacePanel)) throw new Error("Missing workspace panel");
    panel.tool = "observer:watch";
    await panel.updateComplete;
    if (mounted?.mountSignal === undefined) throw new Error("Missing panel mount");
    const { state, mountSignal, lifetimeSignal } = mounted;
    panel.requestUpdate();
    await panel.updateComplete;
    expect(mounted.mountSignal).toBe(mountSignal);
    const work = await mounted.for(mounted.target, { signal: mountSignal });
    const background = await mounted.backgroundFor(mounted.target);
    expect(state.getSnapshot().selectedSession).toMatchObject({ id: session.id, busy: false, model: { provider: "test", id: "model" } });
    expect(state.getSnapshot().selectedSession).not.toHaveProperty("path");
    const changed = vi.fn();
    const invalidated = vi.fn();
    work.onWorkspaceInvalidation(invalidated);
    const unsubscribe = background.state.subscribe(changed);
    const publish = (row: Workspace) => host.registry.invalidateWorkspaceResources(
      contextFrom(host.app, "createWorkspacePanelContext", isWorkspaceContext, row), { reason: "mutation", resources: ["workspace.files"] });
    await publish({ ...workspace, id: "unrelated" });
    await publish(workspace);
    expect(invalidated).toHaveBeenCalledOnce();
    // Switching chats does not remount the panel, so its subscription survives.
    await host.select(local, { ...session, id: "next-chat" });
    panel.tool = "observer:watch";
    await panel.updateComplete;
    expect(mounted.target.sessionId).toBe("next-chat");
    expect(mounted.mountSignal).toBe(mountSignal);
    await publish(workspace);
    expect(invalidated).toHaveBeenCalledTimes(2);
    invalidated.mockClear();
    panel.tool = "missing:other";
    await panel.updateComplete;
    expect(mountSignal.aborted).toBe(true);
    expect(work.signal.aborted).toBe(true);
    expect(lifetimeSignal.aborted).toBe(false);
    await publish(workspace);
    expect(invalidated).not.toHaveBeenCalled();
    panel.tool = "observer:watch";
    await panel.updateComplete;
    const reopened = mounted.mountSignal;
    expect(reopened.aborted).toBe(false);
    // Removal with an update already queued must not leave a live mount behind.
    panel.requestUpdate();
    panel.remove();
    await panel.updateComplete;
    expect(reopened.aborted).toBe(true);
    expect(mounted.mountSignal.aborted).toBe(true);
    changed.mockClear();
    await host.select(local, { ...session, id: "next" });
    host.registry.notifySelectionChanged();
    host.registry.notifySelectionChanged();
    expect(changed).toHaveBeenCalledOnce();
    expect(changed.mock.calls[0]?.[0]).toMatchObject({ selectedSession: { id: "next" } });
    expect(background.target.sessionId).toBe(session.id);
    unsubscribe();
    await host.registry.dispose();
    expect(background.signal.aborted).toBe(true);
  });

  it("pins v6 action and row helpers without lending an unselected row the current prompt", async () => {
    const host = await composerHost();
    const tree = vi.spyOn(workspacesApi, "workspaceTree").mockResolvedValue({ path: "", entries: [], truncated: false, scannedAt: "now" });
    let actionContext: PluginRuntimeContextV6 | undefined;
    let rowHelpers: PluginCallbackHelpers | undefined;
    let treeHelpers: PluginCallbackHelpers | undefined;
    const invalidate = vi.fn<() => void>();
    const plugin: PiWebPluginV6 = {
      apiVersion: 6, name: "Context probe",
      activate: () => ({ contributions: {
        actions: [{ id: "capture", title: "Capture", run: (context) => { actionContext = context; } }],
        workspacePanels: [{ id: "test", title: "Test", render: () => html`Test`, onInvalidate: invalidate }],
        sessionLabels: [{ id: "row", items: ({ helpers }) => { rowHelpers = helpers; return []; } }],
        workspaceLabels: [{ id: "tree", items: ({ helpers }) => { treeHelpers = helpers; return []; } }],
      } }),
    };
    await host.registerExternal("context-probe", plugin);
    await host.refresh();
    const context = contextFrom(host.app, "createPluginRuntimeContext", isRuntimeContext);
    await host.registry.getActions(context).find((action) => action.pluginId === "context-probe")?.run();
    if (actionContext?.helpers.prompt === undefined) throw new Error("Missing selected conversation prompt");
    expect(actionContext).not.toHaveProperty("prompt");
    const { prompt } = actionContext.helpers;
    prompt.insertText("First draft");
    expect(prompt.getText()).toBe("First draft");
    const replacement = await host.remount();
    replacement.replaceText("Replacement draft");
    expect(() => prompt.getText()).toThrow();
    expect(() => prompt.getSelection()).toThrow();
    expect(() => { prompt.insertText("Late result"); }).toThrow();
    expect(replacement.view?.state.doc.toString()).toBe("Replacement draft");
    const navigation = host.root.querySelector("pi-web-standard-sidebar")?.shadowRoot;
    const sessionList = navigation?.querySelector("session-list");
    const workspaceList = navigation?.querySelector("workspace-list");
    if (!(sessionList instanceof SessionList) || !(workspaceList instanceof WorkspaceList)) throw new Error("Row label rendering unavailable");
    sessionList.sessionLabelItems({ ...session, id: "row-conversation", archived: true });
    if (rowHelpers?.files === undefined) throw new Error("Missing row workspace files");
    expect(rowHelpers.target).toEqual({ machineId: local.id, projectId: workspace.projectId, workspaceId: workspace.id, sessionId: "row-conversation" });
    expect(rowHelpers.prompt).toBeUndefined();
    await expect(rowHelpers.selection.focusPrompt()).rejects.toMatchObject({ code: "not-selected" });
    expect(Object.keys(actionContext).sort()).toEqual(["helpers", "state"]);
    workspaceList.workspaceLabelItems(workspace);
    if (treeHelpers === undefined) throw new Error("Missing workspace label");
    // The open chat is irrelevant to a workspace command, but a conversation command still needs one.
    expect(treeHelpers.target).not.toHaveProperty("sessionId");
    await treeHelpers.selection.refreshWorkspacePanels("context-probe:test");
    expect(invalidate).toHaveBeenCalledOnce();
    invalidate.mockClear();
    await expect(treeHelpers.selection.focusPrompt()).rejects.toMatchObject({ code: "unavailable" });
    await actionContext.helpers.selection.refreshWorkspacePanels("context-probe:test");
    expect(invalidate).toHaveBeenCalledOnce();
    expect((await rowHelpers.for(rowHelpers.target)).prompt).toBeUndefined();
    const selected = await rowHelpers.for({ machineId: local.id, projectId: workspace.projectId, workspaceId: workspace.id, sessionId: session.id });
    expect(selected.prompt?.getText()).toBe("Replacement draft");

    const editor = await host.select(local, { ...session, id: "next" });
    expect(() => { prompt.insertText("Late draft"); }).toThrow();
    await expect(actionContext.helpers.selection.focusPrompt()).rejects.toMatchObject({ code: "not-selected" });
    // Workspace commands survive a chat switch: the workspace is still selected.
    await actionContext.helpers.selection.refreshWorkspacePanels("context-probe:test");
    expect(invalidate).toHaveBeenCalledTimes(2);
    expect(editor.view?.state.doc.toString()).toBe("");
    // File handles address the captured workspace, independent of which conversation is open.
    await rowHelpers.files.listFiles("");
    expect(tree).toHaveBeenCalledWith(workspace.projectId, workspace.id, "", local.id, { signal: rowHelpers.signal });
  });

  it("gives displayed-message probes and execution the initiating conversation without requiring a durable entry", async () => {
    const host = await composerHost();
    const probe = vi.fn<(target: PluginCallbackHelpers["target"]) => void>();
    await host.registerExternal("quote", {
      apiVersion: 6, name: "Quote",
      activate: () => ({ contributions: { messageActions: [{
        id: "quote", target: "display", title: "Quote",
        enabled({ helpers }) { probe(helpers.target); return helpers.prompt !== undefined; },
        run({ helpers, message }) { helpers.prompt?.insertText(message.text); },
      }] } }),
    });
    const editor = await host.refresh();
    const chat = host.root.querySelector("chat-view");
    if (!(chat instanceof ChatView) || chat.messageActionContext === undefined || chat.onDisplayedMessageAction === undefined) {
      throw new Error("Message action surface unavailable");
    }
    const input = { ...chat.messageActionContext, message: { role: "assistant" as const, text: "Displayed slice" } };
    const [available] = availableDisplayedMessageActions(host.registry.getMessageActions(local.id), input);
    expect(available?.enabled).toBe(true);
    await chat.onDisplayedMessageAction(input, "quote:quote");
    expect(probe).toHaveBeenNthCalledWith(1, { machineId: local.id, projectId: workspace.projectId, workspaceId: workspace.id, sessionId: session.id });
    expect(probe).toHaveBeenCalledTimes(2);
    expect(editor.view?.state.doc.toString()).toBe("Displayed slice");
  });

  it("hands a chat fence its conversation, but leaves generic text rendering machine-only", async () => {
    const host = await composerHost();
    const seen = vi.fn<(helpers: PluginCallbackHelpers) => void>();
    await host.registerExternal("fence", {
      apiVersion: 6, name: "Fence",
      activate: () => ({ contributions: { contentRenderers: [{
        id: "diagram", languages: ["diagram"], renderMode: "automatic",
        render({ helpers }) { seen(helpers); return html`<b>Preview</b>`; },
      }] } }),
    });
    const editor = await host.refresh();
    const chat = host.root.querySelector("chat-view");
    if (!(chat instanceof ChatView)) throw new Error("Missing ChatView");
    chat.messages = [{ role: "assistant", parts: [{ type: "text", text: "\x60\x60\x60diagram\nx\n\x60\x60\x60" }] }];
    await chat.updateComplete;
    const formatted = chat.shadowRoot?.querySelector("formatted-text");
    if (!(formatted instanceof FormattedText)) throw new Error("Missing chat text");
    await settleDeferredContent(formatted);
    const fence = formatted.shadowRoot?.querySelector("pi-web-content-renderer");
    if (!(fence instanceof ContentRendererHost)) throw new Error("Missing chat fence");
    await settleDeferredContent(fence);
    const captured = seen.mock.calls[0]?.[0];
    if (captured?.prompt === undefined || captured.files === undefined) throw new Error("Missing chat fence handles");
    expect(captured.target).toEqual({ machineId: local.id, projectId: workspace.projectId, workspaceId: workspace.id, sessionId: session.id });
    const { prompt } = captured;
    prompt.insertText("From fence");
    expect(editor.view?.state.doc.toString()).toBe("From fence");

    const genericRoot = document.createElement("div");
    document.body.append(genericRoot);
    render(host.registry.contentRendering.renderText({ machineId: local.id, language: "diagram", text: "same machine" }), genericRoot);
    const generic = genericRoot.querySelector("pi-web-content-renderer");
    if (!(generic instanceof ContentRendererHost)) throw new Error("Missing generic renderer");
    await settleDeferredContent(generic);
    const genericHelpers = seen.mock.calls.at(-1)?.[0];
    expect(genericHelpers?.target).toEqual({ machineId: local.id });
    expect(genericHelpers?.prompt).toBeUndefined();
    expect(genericHelpers?.files).toBeUndefined();

    host.root.remove();
    expect(captured.signal.aborted).toBe(true);
    expect(() => prompt.getText()).toThrow();
  });

  it("binds file previews and nested text renderers only when the file facade matches the host scope", async () => {
    const host = await composerHost(true);
    const seen = vi.fn<(kind: string, helpers: PluginCallbackHelpers) => void>();
    let source: ComposerModelControlContextV6 | undefined;
    await host.registerExternal("file-preview", {
      apiVersion: 6, name: "File preview",
      activate: () => ({ contributions: {
        composerModelControls: [{ id: "source", create(context) { source = context; return document.createElement("button"); } }],
        filePreviewers: [{
          id: "file", title: "File", fileExtensions: ["diagram"],
          supports({ helpers }) { seen("supports", helpers); return true; },
          render({ helpers }) { seen("file", helpers); return html`File`; },
        }],
        contentRenderers: [{
          id: "text", fileExtensions: ["diagram"], renderMode: "automatic",
          supports({ helpers }) { seen("text supports", helpers); return helpers.target.workspaceId === workspace.id; },
          render({ helpers }) { seen("text", helpers); return html`Text`; },
        }],
      } }),
    });
    await host.refresh();
    const files = source?.helpers.files;
    if (files === undefined) throw new Error("Missing host workspace files");
    const mount = async (id: string, previewFiles: typeof files, forward = false) => {
      const root = document.createElement("div");
      document.body.append(root);
      render(host.registry.filePreviewing.renderPreview({
        machineId: local.id, projectId: workspace.projectId, workspaceId: workspace.id,
        ...(forward ? { target: { machineId: local.id, projectId: workspace.projectId, workspaceId: workspace.id, sessionId: session.id } } : {}),
        file: { path: "test.diagram", content: "x", binary: false, encoding: "utf8", modifiedAt: "now", size: 1, truncated: false },
        previewerId: `file-preview:${id}`, files: previewFiles, fail: vi.fn(),
      }), root);
      const preview = root.querySelector("pi-web-file-previewer");
      if (!(preview instanceof FilePreviewerHost)) throw new Error("Missing file preview");
      await preview.updateComplete;
      if (id === "text") {
        const text = preview.shadowRoot?.querySelector("pi-web-content-renderer");
        if (!(text instanceof ContentRendererHost)) throw new Error("Missing nested text preview");
        await settleDeferredContent(text);
      }
    };
    await mount("file", { ...files });
    await mount("file", files);
    await mount("text", { ...files });
    await mount("text", files);
    const fileRenders = seen.mock.calls.filter(([kind]) => kind === "file");
    expect(fileRenders.map(([, helpers]) => helpers.files !== undefined)).toEqual([false, true]);
    // Caller-named IDs decide eligibility and rendering alike; only the host's own source adds handles.
    const [unverified, nested] = seen.mock.calls.filter(([kind]) => kind === "text").map(([, helpers]) => helpers);
    expect(unverified?.target).toEqual(nested?.target);
    expect(fileRenders[0]?.[1].target).toEqual(nested?.target);
    expect(unverified?.files).toBeUndefined();
    expect(nested?.target).toEqual({ machineId: local.id, projectId: workspace.projectId, workspaceId: workspace.id });
    expect(nested?.files).toBeDefined();
    expect(nested?.prompt).toBeUndefined();
    await mount("file", files, true);
    await mount("text", files, true);
    for (const kind of ["file", "text"]) {
      const origin = seen.mock.calls.filter(([name]) => name === kind).at(-1)?.[1];
      expect(origin?.target.sessionId).toBe(session.id);
      expect(origin?.prompt).toBeDefined();
    }
    const direct = fileRenders[1]?.[1];
    expect(direct?.signal.aborted).toBe(false);
    expect(nested?.signal.aborted).toBe(false);
    await host.select(local, { ...session, id: "next" });
    expect(direct?.signal.aborted).toBe(true);
    expect(nested?.signal.aborted).toBe(true);
    await expect(nested?.files?.listFiles("")).rejects.toMatchObject({ name: "AbortError" });
    // A preview mounted after its source ended is over too, not a preview of a custom source.
    for (const kind of ["file", "text"]) {
      await mount(kind, files);
      expect(seen.mock.calls.filter(([name]) => name === kind).at(-1)?.[1].signal.aborted).toBe(true);
    }
    expect(seen.mock.calls.filter(([kind]) => kind === "supports").every(([, helpers]) => helpers.files === undefined)).toBe(true);
  });

  it("shows removable labels, notifies their owner and supports silent withdrawal", async () => {
    const host = await composerHost();
    const { prompt } = await host.pluginPrompt("source");
    const onRemove = vi.fn();
    prompt.setChip?.({ id: "note", label: "Selected note", text: "Context", onRemove });
    const editor = await host.refresh();
    expect(editor.shadowRoot?.querySelector('[aria-label="Pending plugin context"]')?.textContent).toContain("Selected note");
    editor.shadowRoot?.querySelector<HTMLButtonElement>('[aria-label="Remove Selected note"]')?.click();
    await host.refresh();
    expect(onRemove).toHaveBeenCalledExactlyOnceWith("user");
    expect(editor.shadowRoot?.querySelector(".prompt-chip")).toBeNull();
    prompt.setChip?.({ id: "note", label: "Selected note", text: "New context", onRemove });
    prompt.removeChip?.("note");
    await host.refresh();
    expect(editor.shadowRoot?.querySelector(".prompt-chip")).toBeNull();
    expect(onRemove).toHaveBeenCalledTimes(1);
  });

  it.each(["/login", "!pwd", ""])("sends %j as an ordinary prompt with context, and waits for server acceptance", async (text) => {
    const host = await composerHost();
    const { prompt } = await host.pluginPrompt("source");
    const onRemove = vi.fn();
    prompt.setChip?.({ id: "note", label: "Note", text: "Context", onRemove });
    let accept: ((value: { accepted: true }) => void) | undefined;
    const request = vi.fn<typeof api.prompt>(() => new Promise((resolve) => { accept = resolve; }));
    const command = vi.fn<typeof api.runCommand>(), shell = vi.fn<typeof api.shell>();
    host.sendApi(request, { runCommand: command, shell });
    const editor = await host.refresh();
    editor.replaceText(text);
    editor.shadowRoot?.querySelector<HTMLButtonElement>(".send-button")?.click();
    // Double-click before Lit commits sending state must not duplicate delivery.
    editor.shadowRoot?.querySelector<HTMLButtonElement>(".send-button")?.click();
    expect(request).toHaveBeenCalledExactlyOnceWith(session, text === "" ? "Context" : `${text}\n\nContext`, undefined, "local", undefined);
    expect(command).not.toHaveBeenCalled();
    expect(shell).not.toHaveBeenCalled();
    expect(onRemove).not.toHaveBeenCalled();
    expect(host.registry.promptChips.list({ machineId: "local", sessionId: session.id })).toHaveLength(1);
    accept?.({ accepted: true });
    await vi.waitFor(() => { expect(onRemove).toHaveBeenCalledExactlyOnceWith("submitted"); });
    await host.refresh();
    expect(editor.shadowRoot?.querySelector(".prompt-chip")).toBeNull();
    expect(editor.view?.state.doc.toString()).toBe("");
  });

  it("retains chips and the user's draft on failure, then retries successfully", async () => {
    const host = await composerHost();
    const { prompt } = await host.pluginPrompt("source");
    const onRemove = vi.fn();
    prompt.setChip?.({ id: "note", label: "Note", text: "Context", onRemove });
    const request = vi.fn<typeof api.prompt>().mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({ accepted: true });
    host.sendApi(request);
    const editor = await host.refresh();
    editor.replaceText("Question");
    editor.shadowRoot?.querySelector<HTMLButtonElement>(".send-button")?.click();
    await vi.waitFor(() => { expect(editor.shadowRoot?.querySelector('[role="alert"]')?.textContent).toContain("kept for retry"); });
    expect(editor.view?.state.doc.toString()).toBe("Question");
    expect(onRemove).not.toHaveBeenCalled();
    expect(editor.shadowRoot?.querySelector(".prompt-chip")).not.toBeNull();
    await host.refresh();
    editor.shadowRoot?.querySelector<HTMLButtonElement>(".send-button")?.click();
    await vi.waitFor(() => { expect(onRemove).toHaveBeenCalledExactlyOnceWith("submitted"); });
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("restages plugin-saved data through a fresh public facade with new callbacks", async () => {
    const saved = { id: "saved-note", label: "Saved note", text: "Saved context" };
    const original = await composerHost();
    const beforeReload = await original.pluginPrompt("source");
    const oldCallback = vi.fn();
    beforeReload.prompt.setChip?.({ ...saved, onRemove: oldCallback });
    await original.registry.dispose();

    const restored = await composerHost();
    const afterReload = await restored.pluginPrompt("source");
    const callback = vi.fn();
    expect(restored.registry.promptChips.list({ machineId: "local", sessionId: session.id })).toEqual([]);
    afterReload.prompt.setChip?.({ ...saved, onRemove: callback });
    afterReload.prompt.setChip?.({ ...saved, onRemove: callback });
    restored.sendApi(() => Promise.resolve({ accepted: true }));
    const editor = await restored.refresh();
    expect(editor.shadowRoot?.querySelectorAll(".prompt-chip")).toHaveLength(1);
    editor.shadowRoot?.querySelector<HTMLButtonElement>(".send-button")?.click();
    await vi.waitFor(() => { expect(callback).toHaveBeenCalledExactlyOnceWith("submitted"); });
    expect(oldCallback).not.toHaveBeenCalled();
  });

  it("keeps ownership and captured targets across panel closure and navigation", async () => {
    const host = await composerHost();
    const first = await host.pluginPrompt("first");
    const second = await host.pluginPrompt("second");
    // Both panel context factories must supply the registration's own facade.
    host.registry.getApplicationPanels().find((panel) => panel.pluginId === "first")?.render(contextFrom(host.app, "createApplicationPanelContext", isApplicationContext));
    first.captured()?.setChip?.({ id: "same", label: "First", text: "One" });
    host.registry.getWorkspacePanels().find((panel) => panel.pluginId === "second")?.render(contextFrom(host.app, "createWorkspacePanelContext", isWorkspaceContext, workspace));
    second.captured()?.setChip?.({ id: "same", label: "Second", text: "Two" });
    let editor = await host.refresh();
    expect(editor.shadowRoot?.querySelectorAll(".prompt-chip")).toHaveLength(2);
    editor = await host.select(local, { ...session, id: "other" });
    expect(editor.shadowRoot?.querySelector(".prompt-chip")).toBeNull();
    // Retaining a facade targets its original conversation, not the visible one.
    first.prompt.setChip?.({ id: "same", label: "Updated first", text: "Updated" });
    await host.refresh();
    expect(editor.shadowRoot?.querySelector(".prompt-chip")).toBeNull();
    editor = await host.select(remote);
    expect(editor.shadowRoot?.querySelector(".prompt-chip")).toBeNull();
    editor = await host.select(local);
    expect(editor.shadowRoot?.textContent).toContain("Updated first");
    expect(editor.shadowRoot?.textContent).toContain("Second");
    first.prompt.removeChip?.("same");
    await host.refresh();
    expect(editor.shadowRoot?.querySelectorAll(".prompt-chip")).toHaveLength(1);
    expect(editor.shadowRoot?.textContent).toContain("Second");
  });

  it("does not let an obsolete composer erase a remounted composer's draft", async () => {
    const host = await composerHost();
    const { prompt } = await host.pluginPrompt("source");
    prompt.setChip?.({ id: "note", label: "Note", text: "Context" });
    let accept: ((value: { accepted: true }) => void) | undefined;
    host.sendApi(() => new Promise((resolve) => { accept = resolve; }));
    const editor = await host.refresh();
    editor.replaceText("Original");
    editor.shadowRoot?.querySelector<HTMLButtonElement>(".send-button")?.click();
    const replacement = await host.remount();
    replacement.replaceText("New draft after remount");
    accept?.({ accepted: true });
    await vi.waitFor(() => { expect(host.registry.promptChips.list({ machineId: "local", sessionId: session.id })).toEqual([]); });
    const restored = await host.remount();
    expect(restored.view?.state.doc.toString()).toBe("New draft after remount");
  });

  it("does not erase another conversation or edits made while a send is pending", async () => {
    const host = await composerHost();
    const { prompt } = await host.pluginPrompt("source");
    prompt.setChip?.({ id: "note", label: "Note", text: "Context" });
    let accept: ((value: { accepted: true }) => void) | undefined;
    host.sendApi(() => new Promise((resolve) => { accept = resolve; }));
    const editor = await host.refresh();
    editor.replaceText("Original");
    editor.shadowRoot?.querySelector<HTMLButtonElement>(".send-button")?.click();
    await host.select(local, { ...session, id: "other" });
    editor.replaceText("Next conversation draft");
    accept?.({ accepted: true });
    await vi.waitFor(() => { expect(host.registry.promptChips.list({ machineId: "local", sessionId: session.id })).toEqual([]); });
    expect(editor.view?.state.doc.toString()).toBe("Next conversation draft");
    await host.select(local);
    prompt.setChip?.({ id: "note", label: "Note", text: "More context" });
    await host.refresh();
    editor.replaceText("Before send");
    editor.shadowRoot?.querySelector<HTMLButtonElement>(".send-button")?.click();
    editor.replaceText("Edited during send");
    accept?.({ accepted: true });
    await vi.waitFor(() => { expect(host.registry.promptChips.list({ machineId: "local", sessionId: session.id })).toEqual([]); });
    expect(editor.view?.state.doc.toString()).toBe("Edited during send");
  });
});

function field<T>(app: PiWebApp, key: string, constructor: new (...args: never[]) => T): T {
  const value: unknown = Reflect.get(app, key);
  if (!(value instanceof constructor)) throw new Error(`Missing ${key}`);
  return value;
}

function contextFrom<T>(app: PiWebApp, key: string, isContext: (value: unknown) => value is T, ...args: unknown[]): T {
  const method: unknown = Reflect.get(app, key);
  if (typeof method !== "function") throw new Error(`Missing ${key}`);
  const value: unknown = Reflect.apply(method, app, args);
  if (!isContext(value)) throw new Error(`Invalid ${key} context`);
  return value;
}

function isRuntimeContext(value: unknown): value is PluginRuntimeContext {
  return typeof value === "object" && value !== null && "openActionPalette" in value;
}

function isApplicationContext(value: unknown): value is ApplicationPanelContext {
  return typeof value === "object" && value !== null && "machine" in value && "prompt" in value;
}

function isWorkspaceContext(value: unknown): value is WorkspacePanelContext {
  return isApplicationContext(value) && "files" in value;
}

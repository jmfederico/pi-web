# PI WEB plugin implementation reference

This is the documentation entry point for agents and developers building PI WEB plugins. For a short overview of possibilities and installation, use the [plugin guide](https://pi-web.dev/plugins).

## Start here

1. Read [public contracts and examples](#where-to-implement). Use declarations matching the installed PI WEB version; source links track development on `main`.
2. Choose the smallest example that fits the requested workflow. Use supported plugin APIs rather than modifying PI WEB or calling private routes.
3. Follow the relevant sections below for behavior, compatibility, and lifecycle requirements.
4. Test the requested behavior, failure paths, and cleanup. Explain installation, reload/restart steps, and any permissions or model use.

### Find the relevant guidance

- [Capabilities and possible contributions](#what-can-be-built)
- [Browser/server roles and feature behavior](#how-plugins-work)
- [Installation and local development](#install-and-manage)
- [Remote machines](#remote-machines)
- [Contracts, examples, and design boundaries](#agent-development)
- [Shared UI styles](#host-provided-ui-styles), [CSS integration](#css-files-and-shadow-roots), and [themes](#css-first-themes)
- [Primary sidebar panels](#primary-sidebar-panels)
- [Transcript renderers](#transcript-renderers)
- [Shared Markdown and syntax extensions](#shared-markdown-and-syntax-extensions)
- [Shared browser helpers](#shared-browser-helpers)
- [Read-only catalogs and scoped backends](#read-only-catalogs-and-scoped-backends-v5)
- [Binary resources and media delivery](#binary-resources-and-media-delivery)
- [Trust and recovery](#trust-and-recovery)

## What can be built

| Goal | Plugin feature |
| --- | --- |
| Show project health, service links, or environment information | Workspace labels and panels |
| Identify a conversation's workflow and link to its saved context | Session-list labels and public session metadata |
| Add a dashboard, file viewer, or project-specific tool | Workspace panels, file helpers, and browser UI |
| Show a workflow summary or alternate navigation in the primary sidebar | Browser v6 sidebar panels |
| Make common actions easier to find | Action-palette commands and shortcuts |
| Act on a chat message | Message-action callbacks |
| Run builds, tests, or development servers | Workspace terminal commands |
| Customize the appearance | Themes and light/dark theme pairs |
| Preview diagrams or other text formats in chat and Files | Browser content renderers |
| Add Markdown syntax shared by chat and document previews | Browser v6 Markdown extensions |
| Customize tool results and displayed custom messages in chat | Browser v6 transcript renderers, including built-in tool overrides |
| Add file-type previews to Files, including binary files | Browser v6 file previewers |
| Highlight additional programming languages in Files and chat | Syntax highlighters |
| Read or change workspace files | File listing, reading, writing, moving, deleting, and uploads |
| Show live backend results | Requests or streaming channels between a plugin's browser and server entries |
| Deliver generated documents, media, or binary data | Scoped backend resources with browser-ready URLs |
| Save plugin-owned results or preferences | A persistent server-side plugin directory |
| Start a Pi conversation or collaborate with a Pi extension | Host session capabilities and session-local messaging |
| Replace Git's workspace discovery with another system | A workspace provider |

Workspace panels can support deep links and browser history, and refresh when workspace files change or agent work finishes. File and terminal helpers target the panel's machine and workspace, including remote machines.

For example, ask an agent to build “a panel that runs our checks and shows their results,” “a badge linking to this workspace's preview deployment,” or “a review tool that starts a conversation and saves its findings.”

## Pi packages, extensions, and plugins

These are related, but serve different purposes:

- **Pi packages** are installable bundles. They can contain extensions, skills, prompt templates, themes, and PI WEB plugins.
- **Pi extensions** customize the agent: tools, commands, hooks, model providers, and session behavior.
- **PI WEB plugins** customize the web application and its workspace integrations.

One package can contain all three kinds of customization. Installing a package and enabling its PI WEB plugin are separate decisions. Disabling a PI WEB plugin does not remove the package's Pi extensions, skills, or prompts.

Use a Pi extension for agent behavior and a PI WEB plugin for web UI. When a feature needs both, ship them together and let them communicate through the hosted session connection.

## How plugins work

A plugin package declares a browser entry, a server entry, or both:

- **Browser entries** add palette and message actions, panels, labels, themes, content renderers, and transcript renderers. They use host helpers for workspace files, terminals, and prompt editing.
- **Server entries** run in the session daemon. They can serve their browser entry, store plugin data, use host capabilities, or provide workspaces.
- **Package peers** connect a plugin's browser and server entries. The host handles the selected machine and workspace; a plugin does not need to own that workspace to serve it.
- **Capabilities** let a plugin declare the host or plugin functionality it requires. Dependencies must be available at the requested version before the plugin starts.

For entry declarations and lifecycle details, use the [public contracts and examples](#agent-development).

### Shared browser helpers

Use `PiWebPluginV6` from `@jmfederico/pi-web/plugin-api` and declare `apiVersion: 6`. Contribution callbacks receive `context.helpers`. For example, a display action can insert the clicked text into the same conversation's draft without needing a saved entry:

```ts
// Inside a displayed-message action's run callback:
const { prompt } = context.helpers;
if (!prompt) throw new Error("Open this conversation's composer first");
prompt.insertText(context.message.text);
```

Every contribution gets the same host capabilities for the same target. Availability depends on the resource, provider, ownership, execution phase and lifetime, not the kind of contribution. Check conditional handles before offering a command. `helpers.target` holds the captured IDs and `helpers.signal` the callback's lifetime. Both describe the callback, not whatever is selected when you use it.

| Contribution | Target IDs | Always present, besides `browser`, `selection`, `navigate`, `requestRender` and `for` |
| --- | --- | --- |
| Action availability and execution | Selection snapshot; can be empty | Nothing. Even `machine` can be absent. |
| Application panel | Machine; selection when there is one | `machine` |
| Primary sidebar panel | Machine only | `machine` |
| Workspace panel | Workspace; open conversation when there is one | `machine`, `files` |
| Workspace label | The row's workspace | `machine`, `files` |
| Session label | The row's conversation, even when unselected | `machine`, `files` |
| Composer model control | Conversation | `machine`, `files`, `prompt` |
| Message action checks and execution | Session; workspace when known | `machine` |
| Transcript tool resolution, tool and custom-message rendering | Session; workspace when known | `machine` |
| Content renderer eligibility and rendering | Machine; conversation in chat fences, workspace in Files | `machine` |
| File preview eligibility and rendering | Workspace named by the caller | `machine`. `files` only while rendering a host-issued source. |
| Syntax highlighting | Machine; forwarded origin when supplied | `machine` |
| Markdown syntax extensions | Machine only | `machine`. The engine is shared across documents. |

- **Another target:** `await helpers.for({ machineId, projectId, workspaceId, sessionId })` returns the same helpers for any target, without changing the selection. Use `{}` for browser-only work. All other targets require a machine, and a workspace requires its project. A session can be identified even without a known workspace. Every host-issued target, including a transcript, can be passed to `helpers.for(helpers.target)`. Use `satisfies PluginTargetV6` when constructing IDs. The host looks up the workspace; an unknown one rejects. The plugin must be active on that machine, which currently means the selected machine.
- **Outside a callback:** activation provides `helpersFor(target)`, which works the same way for background work. It lasts as long as the plugin and rejects until the plugin has started. Activation also has `state`, the same service as `helpers.state`, so a plugin without any visible contribution can start from a state change.
- **Machine:** `helpers.machine` includes `catalog`, `projects`, `sessions`, `order`, `navigationRows` and `lifecycle`. Only a paired plugin on its own machine gets `machine.backend`; `maintenanceTerminal` needs a Terminal provider.
- **Live navigation state:** `machine.sessions.attention(session)` gives a catalog row's activity and unread state. The optional `busy` flag reports ongoing work even when its activity is `needs-input`. `machine.order` gives the saved project order, workspace order and workspace pins: `load(scope)` reads one, then `ids(scope)` returns it during render, or `undefined` before the first load. Panels and labels rerender when either changes. A catalog row's `pinned` flag covers every pin scope, so use `ids({ kind: "session-pins", projectId, workspaceId })` to choose between Pin and Unpin.
- **Catalog changes:** `machine.onCatalogChange(listener, { signal })` says when earlier catalog reads can be out of date on the selected machine. `projects` covers projects and their workspaces and may name a `projectId`. A `sessions` hint may identify a `workspace` (`projectId` and `workspaceId`), working directories (`cwds`), or a `sessionId`. Use these hints to narrow which lists to reread. Without a reliable match, invalidate all relevant lists. Hints are not replacement data. Session changes made through this browser, by PI WEB or any plugin, give a hint when the request settles, even if it fails. Changes made elsewhere can arrive late or not at all. Ignore unknown kinds. The returned function unsubscribes; the optional signal can end the subscription earlier.
- **Live browser sessions:** `machine.sessions.browser.getSnapshot()` reads the selected workspace's session list on that machine, including unsaved sessions, the number still starting, and a loading indicator while the initial list or a navigation target is pending. The active [sidebar panel](#primary-sidebar-panels) can defer archived rows, so this snapshot is not an inventory of saved sessions. Rows include display labels, known parent IDs, activity and unread state, and a busy flag independent of the activity cue. Session file paths and transcript entries are not included. Unsaved rows can also report active or failed creation. `browser.subscribe(listener, { signal })` reports changes and yields `undefined` when the browser leaves the machine or workspace. Use `machine.catalog.sessions` to look up saved sessions without selecting a workspace. `browser.run(workspace, command, { signal })` targets the current workspace by ID. It can open or discard a browser session (including an unsaved session), mark sessions read, archive or permanently delete a set, and open the cleanup preview. To open cleanup without a workspace selected, call `browser.openSessionCleanup()` on the callback helpers instead. Permanent deletion is only for archived sessions; ask for confirmation in the calling UI. Session IDs must still belong to the named workspace. Native bulk actions report individual failures through browser notices.
- **Shared order:** `machine.order.load(scope)` reads the saved order and `machine.order.ids(scope)` returns the last loaded IDs. `machine.order.move(scope, { id, neighborId, placement: "before" })` saves a relative move for projects, workspaces, or existing session pins. Both rows must belong to the same scope. Plugins can use this from any machine-targeted contribution; it does not select a row or change the current view.
- **Browser navigation rows:** Read `machine.navigationRows.getSnapshot()` during render for the projects and workspaces this browser has loaded. It includes loading state, whether workspace selection is needed, rolled-up attention, and workspace removal status. Use the [catalog](#read-only-catalogs-and-scoped-backends-v5) to list other projects' workspaces. When available, `machine.navigationRows.attention(target)` reads live rolled-up attention for any known project or workspace on the selected machine, whether or not its row is loaded. Use `machine.navigationRows.currentLabels(target)` to render contributed labels for a loaded workspace or a live session. Unknown or unloaded rows give no labels. These methods require the target machine to be selected.
- **Native navigation rows:** what the host UI does for any row on the selected machine. `machine.navigationRows.open(target, { signal })` opens a project or a workspace already listed for the current project, following native focus and mobile navigation. `machine.navigationRows.startSession({ projectId, workspaceId }, { signal })` selects a workspace, starts a session there and opens Chat. Call it from a user action. It resolves at dispatch, not at creation, and rejects without creating a session if the user navigates away first. `machine.navigationRows.openActions(target, button, options)` toggles the host menu without selecting the row. Start the button at `aria-expanded="false"`; the host keeps it current. Pass `order: "host"` to include Move actions if you show the host's order. Removing a workspace is only offered in the selected project. `machine.navigationRows.resolveLabels({ projectId, workspaceId }, { signal })` returns live `workspace()` and `session(row)` renderers, which return empty lists when no labels apply. Look them up from an event handler or component lifecycle and render labels outside the row button. Menus and label lookup require the machine to be selected, not the row. `machine.navigationRows.workspaceCreation(projectId)` reads the enabled creation action for the current project (if available). Call `createWorkspace(projectId, action.id, { signal })` from a user action to invoke it, with the same workflow and feedback as the host.
- **Files and terminal:** `helpers.files` and `helpers.terminal` act on the target's workspace, selected or not. Terminal needs a provider, and opening it in the UI needs that workspace to be selected. File handles you already hold keep working for their captured workspace after the user switches machine, so an upload or save can finish. Session operations recheck that the plugin is active on the machine before each request.
- **Draft:** `helpers.prompt` exists only for the selected, unarchived conversation. Text operations need the editor that was mounted when the helpers were created; chips don't. If the editor wasn't ready, call `helpers.for(helpers.target)` once it is. An empty string from `getText()` means an empty draft. Revocation does not withdraw staged chips.
- **Selection:** each `helpers.selection` command needs only its own level to still be selected. A workspace label can call `startSession()` whichever chat is open, while `focusPrompt()` needs a conversation. `selection.archiveSession()` acts like the Archive button and moves to another chat; `machine.sessions.archive(target)` archives any saved session and leaves navigation alone.
- **Navigation:** a complete destination defaults to the captured machine. Use one to go to a different row. A patch requires the target's IDs to still match the URL; IDs the target lacks are not checked. To open a workspace tool from another session's row without changing the chat, patch with `view: "workspace"`, `tool` and the row's machine, project and workspace IDs, omitting `sessionId`.

#### Shared state and composition

These helpers are also available to background work.

- **Observe the browser.** `context.state` is the snapshot from when the callback was called; a panel can keep showing it after the browser has moved on. `helpers.state.getSnapshot()` returns a current one, in the same shape: detached selection data, `mainView`, `workspaceTool` and `piWebStatus` when known. The selected session includes `busy` and its active `model` (provider and ID) when known. This is the open chat, not necessarily your target. Use the machine catalog for other saved sessions. `helpers.state.subscribe(listener)` delivers changed snapshots after UI commits, not an initial value.
- **Observe a workspace.** `helpers.onWorkspaceInvalidation(listener)` reports resource invalidations for the captured workspace. File changes made through this browser are reported for any workspace. Agent activity is reported only while that workspace is selected, so reload when it is selected again. This is not a filesystem watcher. Refreshing a panel alone does not notify subscribers. Both subscriptions return an unsubscribe function, end with `helpers.signal` and accept `{ signal }` for earlier cleanup. In a panel, pass `mountSignal` and subscribe again only when it is a different object. The bundled [Workspace Tasks](https://github.com/jmfederico/pi-web/tree/main/pi-web-plugins/workspace-tasks) panel does this.
- **Act on history.** From a user gesture, call `helpers.selection.fork(entryId)` or `goBack(entryId)` for a loaded, durable entry in the selected conversation. The host checks fresh history and protects an existing draft. Supply any other confirmation yourself. Both resolve with `"done"`, or `"cancelled"` when the user or a session hook declined and nothing changed. An optimistic message without an entry ID cannot be used.
- **Forward origin IDs.** Pass `target: helpers.target` alongside `machineId` in content, Markdown, syntax highlighting and file-preview requests. The machine must match; a file preview also requires a matching project and workspace. Eligibility and rendering receive the same IDs. IDs alone grant no `files`, `terminal` or `prompt` handles. If the host can independently verify the workspace, as it can for a [file preview with a matching host-issued source](#contribute-file-previewers), the renderer gets its own handles. Otherwise, use `await helpers.for(helpers.target)` to look up the workspace. The shared Markdown parser stays machine-only; embedded code previews receive the origin. Omitting the target retains the original capability behavior.

#### Errors and cancellation

Anything that returns a promise reports every failure by rejecting. Anything else throws.

| Failure | How to recognize it |
| --- | --- |
| The browser no longer shows the target | `error.code === "not-selected"` |
| The target has no such scope, the conversation doesn't support the action now, or the plugin, provider, workspace, tool or editor isn't available | `error.code === "unavailable"` |
| The callback, mount or plugin ended, or you cancelled the request | `error.name === "AbortError"` |
| Malformed target | `TypeError` |

Host refusals with a `code` have the name `PluginHelperError`. Match the code, not the message, and treat an unknown code as `unavailable`. Failed requests keep their own error; for selection commands, the host also shows it. Commands that open something, such as `startSession()` or a picker, resolve once it is open. Anything that fails there later is shown there.

Stop work when `helpers.signal` aborts. For renderers, file previewers, syntax highlighting and composer controls, that is when the render, run or mount ends. For everything else, including panels, labels and actions, it is when the plugin ends: closing a panel does not abort it, so an upload can finish. `helpers.mountSignal` is present while rendering and ends on unmount. A panel gets the same object on every render of one mount, and a new one after it is closed or its workspace changes; switching chats is not a remount. Use it for work that must stop on unmount. Eligibility checks run before any mount, so don't keep their helpers. `helpers.lifetimeSignal` lasts until plugin disposal. Use `helpers.backgroundFor(target)` for a save that should survive unmount. All three lookups (`for`, `backgroundFor` and activation's `helpersFor`) accept an optional second argument `{ signal }` to cancel the lookup and revoke the resulting handles earlier. The signal never reports selection changes. Cancellation does not roll back work the host already accepted. Keep synchronous checks and resolvers free of I/O and side effects. Use event handlers for mutations.

#### Versions within v6

v6 is stable: minor versions only add. Each addition is marked `@since 6.x` in the type declarations.

- **To require an addition,** set `minApiMinor` next to `apiVersion`. An older host rejects the plugin before activation and says which version it needs.
- **To use one when available,** leave `minApiMinor` lower and check `apiMinor` from the activation context.

`apiMinor` says that an API exists, not that a conditional handle is available now. It covers every machine, because they all [run the same PI WEB version](#remote-machines). TypeScript cannot check the minimum you declare, so build against the oldest version you support. Keep using `requires` for separately versioned capabilities and other plugins.

#### Migrating from v5

- Move shared fields such as `context.files` under `context.helpers`, and machine services such as `context.catalog` under `context.helpers.machine`.
- Read IDs from `helpers.target` and the signal from `helpers.signal`. Renderer inputs no longer repeat `machineId`, `scope` or `signal`.
- Replace `context.peer` with `helpers.machine.backend?.forScope({ kind: "workspace", projectId, workspaceId })`, and `projects.listProjects()` with `catalog.projects.list()`.
- Return or await `browser` and `selection` commands; they are all asynchronous now, and reject on failure.
- Replace activation's `selection` with `state`. Its snapshots also have the view, tool and status, and the selected session's `busy` and `model`. `context.state` has the same shape.
- Panel-local queries and entry history shortcuts stay on their own contexts. See [shared state and composition](#shared-state-and-composition) for the general equivalents.

Declarations without callbacks, such as stylesheets and icon themes, receive no helpers. Hosts supporting only v4/v5 reject v6 before activation. To support them, keep a v5 entry and its feature checks; declaring v5 does not opt into helpers.

### Tabs without a workspace

Application panels can show machine dashboards before a project, workspace, or session is selected. Workspace panels require a selected workspace. Both appear in the tool tabs and follow selection changes; terminal-backed actions also require an available Terminal provider.

Application-panel command helpers keep their execution scope explicit. `context.helpers.terminal` targets the selected workspace and returns workspace run records. `context.helpers.machine.maintenanceTerminal` targets the machine's maintenance directory and returns maintenance run records, without workspace identity. Use the latter only for an explicit application action, such as Update; viewing Terminal does not create a maintenance shell.

Older hosts may omit application tabs or maintenance commands; update PI WEB to use them.

### Primary sidebar panels

Use `activate().contributions.sidebarPanels` in a browser v6 plugin to add a selectable panel to the primary sidebar, shown in the **Navigation** view on mobile. The API is stable. One panel shows at a time. The host owns the machine switcher, Actions button and the icon switcher at the bottom, which appears once there is a choice. The bundled **Standard** plugin is enabled by default. If the chosen panel is unavailable or fails to render, the host tries Standard and then the other available panels without changing the saved preference.

```ts
import type { PiWebPluginV6 } from "@jmfederico/pi-web/plugin-api";

export default {
  apiVersion: 6,
  name: "Location summary",
  activate: ({ html }) => ({
    contributions: {
      sidebarPanels: [{
        id: "location-summary",
        title: "Location summary",
        render: ({ machine, state }) =>
          html`<p>${machine.name}: ${state.selectedProject?.name ?? "No project selected"}</p>`,
      }],
    },
  }),
} satisfies PiWebPluginV6;
```

The `title` names the switcher button. Supply an optional decorative SVG `icon` that uses `currentColor` and fits a 20×20 px box; without one, the button shows the title's first character. Keep `render` synchronous and repeatable, and return any UI you like: no navigation tree is required.

`context.layout` describes the shell viewport. On mobile, panels that render Projects, Workspaces and Sessions can honor `expandedGroup` and use `toggleGroup()` to coordinate with the shell's Machines list. Panels with a different layout can ignore the group request. `focusNeighbor()` hands off directional keyboard focus to the adjacent native group; `cancelFocus()` returns focus to Chat. These controls belong to the current panel mount.

Set `deferArchivedSessions: true` on a panel that loads archives through the [catalog](#read-only-catalogs-and-scoped-backends-v5). While that panel is active, the browser list can omit archived sessions other than a requested or remembered selection. Use the browser snapshot for live state and commands, and wait for pending navigation to resolve before choosing the current or archived view. Switching to a panel without this option restores the full browser list.

A mounted panel can provide `visibleSessionIds(body, list)` to restrict the host’s automatic session selection, for example after archiving a selected session. The proposed browser session list may differ from the rows currently rendered. Return visible IDs from that list, an empty array if none are visible, or `undefined` to let the host choose candidates using its default policy. This callback is synchronous and does not change explicit session navigation.

Switching panels is a browser preference. It does not change the selection, URL or history, and shared links open without the sender's plugin. A sidebar panel ID is not a `view` or `tool`.

| Need | Use |
| --- | --- |
| Projects, workspaces and sessions, including unselected ones | `helpers.machine.catalog`, with `onCatalogChange` to know when to read again |
| Activity, unread state, saved order and pins | `helpers.machine.sessions.attention()` and `helpers.machine.order` |
| Open a row | `helpers.navigate()` with a complete [destination](#panel-and-tab-navigation), from an event handler |
| Start a session in any workspace and open Chat | `helpers.machine.navigationRows.startSession({ projectId, workspaceId })` |
| Show the host's menu for a row | `helpers.machine.navigationRows.openActions(target, button)` |
| Show contributed workspace and session labels | `helpers.machine.navigationRows.resolveLabels({ projectId, workspaceId })` |

These are shared [v6 helpers](#shared-browser-helpers), not sidebar-only operations.

- **State and lifetime:** Like other panels, a sidebar gets the v6 browser snapshot and uses `helpers.mountSignal` for work that should end on replacement, a machine change, or plugin disposal. The helpers themselves follow the plugin lifetime. Their target is the machine alone; use `helpers.for(target)` for workspace files or a terminal.
- **`focus(body, target?)`** chooses where **Focus Sidebar** lands. Commands such as **Focus Sessions** name a target, which you can ignore. Return `false` to let the host focus the panel body.

To show the host's activity marks and label links in a shadow root, opt it into the [shared UI styles](#host-provided-ui-styles). Hosts without v6 reject the plugin; v4 and v5 plugins cannot contribute sidebar panels.

### Dismiss a completed workspace command

Workspace terminal commands are kept in Terminal history by default, even with `open: false`. To discard a run your plugin no longer needs, call `dismiss()` on the handle returned by that `context.helpers.terminal.runCommand()` call. For example, keep failed probes available for diagnosis:

```ts
if (!context.helpers.terminal) throw new Error("Workspace terminal unavailable");
const handle = await context.helpers.terminal.runCommand({ title: "Check Git status", command: "git status --short", open: false });
const result = await handle.completed;
if (result.status === "succeeded") await handle.dismiss?.();
```

`dismiss()` waits for the run to finish, removes it from history, and closes its terminal if it still belongs to the run. It leaves a terminal alone if the user continued it as an interactive shell. The method acts only on its own run; a run ID from history is not enough to dismiss a run. Maintenance commands do not offer dismissal. Older Terminal peers omit `dismiss()` and retain the run.

### Restart services on a machine

Browser v6 callbacks with a machine expose `context.helpers.machine.lifecycle`. Its `requestRestart()` opens the host's restart dialog on the context's captured machine. Pass `{ services: "web" | "sessiond" | "both" }` to preselect services. A direct request is cancelled if its callback ends before launch. For a direct user-facing button, pass an explicit service choice and `confirm: false`; identify the machine and services and show the interruption warning beside that control.

The host resolves commands from that machine's status API and launches its maintenance terminal. Missing targeted commands never fall back to restarting both services or to another machine. Retained contexts reject requests after machine selection changes. The promise returns `"cancelled"` when confirmation is dismissed or `"launched"` when the terminal accepts the command. Neither reports restart completion or service health. Direct-launch failures are displayed by the host and reject; confirmation errors remain in the dialog for retry or cancellation. Removing a dialog during launch does not cancel that launch: its promise still reports acceptance or rejects. Feature-detect the capability on older hosts rather than bypassing it with a raw restart command. Update installation planning and confirmation remain with the update CLI.

### Follow selection while a tab is closed

Plugins can follow the selected machine, project, workspace, and session even while their tab is closed. On v6, use the [`state` service](#shared-state-and-composition); on v5, activation's `selection`. This provides basic selection information, not the transcript or private session-file path. Older hosts may lack selection observation; update PI WEB when a plugin needs it.

### Read public session metadata

Plugins can publish namespaced session metadata to identify workflows and link to saved context. It is browser-public data saved with the conversation, available after reopening without a live Pi connection. Missing metadata is not inferred from titles or conversation text.

Only deliberately published session metadata is exposed, not arbitrary Pi custom entries. Keep secrets and private extension state out of it. Namespaces organize data rather than enforce ownership or authorization, and plugins must validate their own schema and render values as untrusted input. Browser API v4 remains unchanged; older hosts omit the field.

A hosted Pi extension can prepare a metadata update by emitting `pi-web:session-ui-metadata-draft:v1` with `{ namespace, value, accept }`. Use a JSON object for `value` to replace that namespace or `null` to remove it. The host synchronously calls `accept` with a validated custom-entry draft. Commit that draft with the relevant turn-end entries, or pass its `customType` and `data` to `pi.appendEntry` in a command. Updates apply in commit order and affect only the named namespace. The total metadata must stay within 16 KiB; updates that would exceed that limit when applied are ignored. An older host may not answer; treat the update as optional. Preparing the draft alone does not publish it.

### MCP manager

The bundled `@jmfederico/pi-mcp-manager` package (`pi-packages/mcp-manager`) provides the **MCP** tab through plugin ID `mcp-manager`. It is enabled by default and follows the selected machine. Its thin Pi extension loads configured servers in standalone Pi TUI sessions and PI WEB without a web runtime dependency. Management controls exist only in the web plugin; the package adds no TUI management commands.

The package follows [one-time provisioning](#one-time-package-provisioning). Remove it through **Settings → Packages** and reload idle sessions to stop loading its servers; reinstall it from the same page to restore it. Disabling only the PI WEB plugin hides management while the installed extension continues loading servers. Native Pi MCP configuration and authentication remain Pi-owned.

See [managed MCP configuration](config.md#managed-mcp) for package-owned global/project files, environment enforcement, trust, and manual migration.

### Automatic session naming

The bundled **Session naming** Pi extension (`@jmfederico/pi-session-naming`) names each new conversation from its first prompt in PI WEB and the TUI. Remove it through **Settings → Packages** to use another naming extension; reinstall it from the same page to restore naming.

See [Session naming configuration](config.md#session-naming) for model, token-budget, thinking-level, and timeout settings, plus migration from the old core settings.

### Dispatch a session from a Pi extension

Trusted hosted Pi extensions can start an independent conversation in a workspace of the same registered project, with a prompt, name, and public metadata. Model and thinking settings inherit from the initiating conversation unless explicitly overridden. Dispatch respects the same delegation restrictions as `spawn_session`.

Older hosts may lack this capability. After upgrading, restart the session daemon when safe to load it; restarting interrupts active sessions and terminals.

### Add indicators to session-list rows

Plugins can add text, links, or custom indicators to conversations, including unselected and archived rows. Indicators can use public session metadata to open saved workflow context on the row's machine and workspace without a live Pi connection.

They appear on session rows in the sidebar, not in the top Session pill or transcript bubbles. Older hosts ignore session labels; update PI WEB to use them.

### Discover projects on the context's machine

Plugins can list registered projects and suggest directories using the same search as **Add Project**, even before a project is selected. Discovery is read-only and stays on the initiating machine; remote failures do not substitute gateway projects. Where available, `projects.getWorktreeFolder(projectId)` returns the resolved parent path on that machine, with `configured: false` for the suggested fallback rather than a saved convention. Older hosts may lack the discovery or worktree-folder method.

### Attach text context to a message

Plugins can stage labeled, removable text chips in a ready, non-archived conversation's composer. Chips stay with that conversation when you switch tabs or selections. **Send** appends their text verbatim to your message; chips can also be sent alone. Messages with chips are ordinary prompts, even if typed text starts with `/` or `!`.

Chips clear when the server accepts the prompt, not when the agent finishes. Failed sends retain them for retry. Staging is browser-memory-only and clears on reload unless the plugin restores its own saved data. Older hosts may lack chip support; update PI WEB to use it.

### Write, move, and delete workspace files

`context.helpers.files.writeFile`, `moveFile`, and `deleteFile` take workspace-relative paths. The host refuses paths that escape the workspace, including through symlinked folders, and checks this before creating missing parent folders. These checks don't lock the workspace against concurrent changes.

- **Write:** `writeFile(path, content)` replaces existing content by default and creates missing parent folders unless `createDirs: false`. With `{ overwrite: false }`, the filesystem refuses any existing entry. Writing to a symlink updates the existing file it points to inside the workspace; links to missing or outside targets are refused.
- **Move:** `moveFile(fromPath, toPath)` renames a file or symlink entry. A symlink is moved, not its target. By default, the host refuses a destination that exists when checked, but it can't reserve the destination; an entry created concurrently can still be replaced. With `{ overwrite: true }`, an existing file or symlink is replaced; directories aren't. Moves across filesystems fail; there is no copy fallback. The result's `size` and `modifiedAt` describe the moved entry, which for a symlink is the link itself.
- **Delete:** `deleteFile(path)` removes a file or symlink, never a symlink's target.

### Delete workspace directories

Browser plugins can remove an empty directory with `context.helpers.files.deleteDirectory(path)` without running a terminal command or installing a server plugin. Pass a workspace-relative path. To remove a non-empty directory and all its contents, explicitly pass `{ recursive: true }`. The operation deletes directly, not to trash; the plugin decides when to ask for confirmation.

The host refuses the workspace root and paths that escape the workspace. Deleting a symlink removes the link, not its target, and recursive deletion does not follow symlinks in the tree. Use `deleteFile` for regular files. Directory deletion returns `{ path, existed }`, with a normalized path and `existed: false` if the entry was already missing.

On v5, check `files.capabilityVersion === 1` and `typeof files.deleteDirectory === "function"` before offering the action. If a request fails, report the error without falling back to another deletion method.

### Move or rename workspace directories

Call `context.helpers.files.moveDirectory(fromPath, toPath)` with two workspace-relative paths. The source must be a directory, not a file or symlink, and the destination parent must already exist. The host renames the directory in one operation, preserving its contents, including empty subdirectories and symlinks. The result is `{ fromPath, toPath }` with normalized workspace-relative paths.

**An existing empty destination directory may be replaced**, depending on the host filesystem. Before renaming, the host checks that the paths stay inside the workspace, refuses moves of or to the workspace root, and rejects a file or symlink at the destination. These checks do not protect against concurrent changes to the paths. Moves into a descendant or across filesystems fail; there is no copy-and-delete fallback.

On v5, check `files.capabilityVersion === 1` and `typeof files.moveDirectory === "function"` before offering the action. If a remote request times out, refresh the workspace listing before retrying: the remote machine may still complete the move.

### Opening workspace files from chat

Chat links such as `[Report](./reports/report.pdf)` open in the bundled Files panel, where you can preview supported formats or download the file. Relative paths resolve from the session’s workspace root; absolute paths must be inside that workspace.

Bare file URLs also become links in chat prose: `file://./reports/report.pdf` is relative to the workspace root, and `file:///absolute/path/to/report.pdf` works for absolute paths inside the workspace. Paths in code and bare paths without `file://` stay as text. Use percent encoding for spaces (`%20`) and reserved filename characters such as `#` (`%23`) and `?` (`%3F`).

Links retain a download URL for modifier/new-tab clicks and when no panel accepts them. PI WEB never sends a `file://` link to the browser’s local filesystem. The server still checks that the file is inside the workspace.

Other workspace panels can handle these links too, letting a plugin open a file in its own viewer.

### Panel and tab navigation

**Panel ID migration.** `routeAliases` and `navigationAliases` have been removed from application and workspace panel contributions. Remove these options from plugins; declarations that still supply them fail registration. Update saved links to the current qualified contribution ID and its query namespace. Short tool names such as `files` and historical IDs such as `core:workspace.files` or `core:workspace.terminal` no longer select the bundled panels; use `pi-web.files:workspace.files` and `pi-web.terminal:workspace.terminal`. Remote plugins still use the host's source-to-runtime ID mapping; this is not an author-configurable alias mechanism. Action `shortcutAliases` are unchanged.

Links use `view` for `navigation`, `chat`, or `workspace`, and `tool` for a qualified application or workspace tab ID. Contribution IDs do not belong in `view`. Invalid destinations show a warning or unavailable-tab message rather than silently selecting another tool.

Plugin navigation can open a complete destination or patch the current URL, select a saved item within a tab, and push or replace browser history. Complete destinations use host restoration defaults for omitted fields; patches preserve omitted URL fields. When opening a known session elsewhere, supply its machine, project, and workspace explicitly.

**Session IDs.** Browser URLs, plugin navigation, and PI WEB session APIs use exact, case-sensitive IDs. Pass the full `session.id` returned by the session catalog or creation response. Abbreviated IDs produce a missing-session destination instead of matching or expanding a prefix; update old shortened links and integrations to use full IDs. Short IDs shown in labels are display-only.

For navigation within a panel, read `context.navigation.query` and use `context.navigation.patch({ page: "details", item: id })` to update several keys in one history entry. A `null` value removes a key. An application panel has `navigation` only while it is the selected or default panel, or a workspace is selected. Changing query state in a default standalone panel puts its ID in the URL in the same history entry. When a workspace is selected, the URL must match that workspace to read or write its panel state. `helpers.navigate()` also accepts a `query` for a known application panel without a workspace. Other destinations with queries still need a project, workspace and tool.

Older hosts ignore the options argument and still treat the destination as a complete replacement; upgrade PI WEB before relying on patch behavior or history replacement. Hosts without destination-query support also ignore `query`; upgrade before relying on exact item selection.

### Composer model controls

Browser API v6 plugins can add a compact control beside the model and reasoning controls with `activate().contributions.composerModelControls`. Each contribution has an `id` and `create(context)`. Return a fresh, detached `HTMLElement` synchronously, or `undefined` if the control does not apply. For asynchronous eligibility checks, return an element you can update or hide when the check finishes; returning `undefined` does not schedule another check for the same target. Native buttons and selects can use `ui-button` and `ui-select` in the composer toolbar. Keep the control short enough to use in a narrow pane.

The context has the active model’s `provider` and `id`, and `helpers.target` names its conversation. When available, `context.helpers.machine.backend` is the same [paired backend](#read-only-catalogs-and-scoped-backends-v5) used by other plugin surfaces, bound to the plugin and the session’s machine. Use `forScope` to target the appropriate workspace; passing session IDs does not replace backend validation. Use `context.helpers.signal` to cancel requests, close subscriptions, and release resources when the composer unmounts, the target changes, or the plugin is unloaded. The host keeps the same element mounted during draft and status updates for the same target. The plugin owns the setting, including which models and accounts support it, what it costs, how it is saved, and how it affects requests. PI WEB does not maintain a provider capability list, and contributing a control does not grant access to model requests.

### Workspace creation action

An action contribution can set `placement: "workspace-create"`. The first enabled action with that placement also appears as **+** in the visible Workspaces heading for the selected project. Use it to open a creation flow, not to run an operation immediately. The action remains in the action palette on hosts that do not support the placement.

After a successful mutation, `context.helpers.selection.refreshProjectWorkspaces()` re-lists the project without changing the selected workspace or conversation. It requires the captured project to still be selected.

### Message actions

Plugins can add buttons beside transcript messages, for example to quote text into the next prompt or start a review. Actions can target a saved entry or displayed text, including a streaming message. They receive the clicked message's ordinary text, not thinking, image data, tool payloads, or a whole-transcript subscription.

**Plugin actions do not automatically ask for confirmation.** Plugins must provide any needed safeguards. Built-in **Fork** and **Go back** retain their confirmations. On a non-user message, they retain its checkpoint and intervening history before the next checkpoint; on a user message, they act before that entry and restore its text to the editor. Neither action reruns commands or reverses filesystem changes.

Older hosts may ignore message actions or lack newer display-action features; update PI WEB before relying on them.

### Transcript renderers

Browser v6 plugins can contribute `transcriptRenderers` to customize tool entries, including built-in tools, and displayed custom messages. The host retains the transcript frame and its controls; the plugin supplies the entry body. Rendering changes presentation, not tool execution or session history. Hidden custom messages remain hidden; this API does not expose `appendEntry`.

Each contribution has a unique local `id`. Declare the host capability `pi-web/transcript-rendering@1` (`pluginId: "pi-web"`, `id: "transcript-rendering"`, `version: 1`) in `requires` when the plugin needs this feature on older hosts. The capability is a feature marker; rendering uses contributions, not capability methods.

**Tools** contribute `{ id, target: "tool", resolve(toolName, next, context) }`. There is no declarative `toolName` field: the resolver chooses which names to handle. Resolvers run synchronously in plugin discovery order, so the first resolver gets first refusal. Asynchronous import completion does not change that order. A resolver returns a `TranscriptToolRendererV6`—an object with `render(input): TemplateResult | undefined`—or `undefined`.

- **Delegate:** return `next()` for a name you do not handle.
- **Replace:** return your own renderer without calling `next()`.
- **Wrap:** call `next()` to obtain the downstream renderer, then return a renderer that calls `downstream.render(input)` and decorates its result.

`next()` returns renderer callbacks, not HTML. Treat the returned renderer as read-only; return a new renderer object to replace or wrap it. The web transcript supplies its core default renderer at the end of the chain, so wrappers can decorate the normal tool card as well as another plugin's renderer. Delegating unchanged all the way to that default keeps the normal view without a custom-view toggle. The resolver type still permits `undefined` for contexts without a supplied default. Returning `undefined` from a resolver ends selection; the host does not automatically try later resolvers and instead shows the core fallback. Returning `undefined` from a selected renderer's `render` also shows that fallback without restarting selection.

A resolved tool renderer may set `placement: "activity" | "standalone"`. Omission means `"activity"`, retaining normal grouping. `"standalone"` keeps the tool entry outside collapsed activity, including quiet mode, its default view, and fallback after a declined or failed render. Placement belongs to the returned renderer, not the contribution: unchanged delegation preserves downstream placement; a wrapper chooses its own placement or copies the downstream renderer's property. Older hosts ignore placement, so update PI WEB before relying on standalone visibility; `transcript-rendering@1` alone does not detect this addition.

The host resolves tools before grouping, including entries in collapsed activity, and reuses that selection when rendering the same entry snapshot. Keep resolvers side-effect-free and repeatable; do not rely on a resolver running on every render or view toggle. Selection can repeat when entry snapshots, eligible contributions, or transcript scope change. A resolver failure uses normal grouping and the core fallback; a render failure retains the selected placement.

**Custom messages** contribute `{ id, target: "custom-message", customType, render }`. The first eligible contribution in discovery order with an exact, case-sensitive `customType` wins, like TUI custom-message rendering. Messages have no `next` callback. Declining or failing does not try a later matching message renderer.

The [standalone example](https://github.com/jmfederico/pi-web/tree/main/examples/transcript-renderer-plugin) demonstrates actual tool chaining: a wrapper resolver precedes the checks renderer in the same contribution array. Its core pattern is:

```ts
{
  id: "checks-wrapper",
  target: "tool",
  resolve(toolName, next) {
    if (toolName !== "example_checks") return next();
    const downstream = next();
    if (!downstream) return undefined;
    return {
      ...downstream, // Preserve placement when wrapping.
      render(input) {
        const body = downstream.render(input);
        return body === undefined ? undefined : html`
          <div><p>Rendered by the example plugin</p>${body}</div>
        `;
      },
    };
  },
}
```

`helpers.target` contains `machineId` and `sessionId`, with optional `projectId` and `workspaceId`. A tool `entry` contains `toolName`, `status` (`pending`, `running`, `success`, or `error`), and optional `toolCallId`, `args`, `content`, `details`, and `resultText`. A custom-message `entry` contains `customType`, `content`, and optional `entryId` and `details`. Treat opaque `args`, `content`, and `details` as untrusted data: validate your own schema before using them.

Both tool and message `render` callbacks receive `{ entry, fail, helpers }` and, when available, their own paired `helpers.machine.backend`. The backend uses the [scoped backend interface](#read-only-catalogs-and-scoped-backends-v5) on `helpers.target.machineId`, not the currently selected machine. Each renderer in a tool wrapper chain receives its own package's backend, even when a wrapper forwards its input downstream. Browser-only plugins have no backend, so check availability before offering backend-dependent actions. Requests and channels are cancelled with the render's `helpers.signal`, and retained backend handles cannot start new work after cancellation.

Rendering is synchronous and returns a Lit `TemplateResult` or `undefined`; returning a Promise is unsupported. Unlike resolver delegation through `next()`, returning `undefined` from `render` declines the current body and retains the existing view without restarting selection. An empty template deliberately renders an empty body. A thrown error or `fail(error)` restores the existing view. The host's default-view control also lets the user bypass the custom body.

Rendering may repeat as inputs change. Keep it repeatable and do not execute tools or session operations as a side effect of rendering. Honor `helpers.signal` for asynchronous work and release resources: it aborts when inputs change, the entry unmounts, the plugin is disabled, or the user selects the default view. Report asynchronous failures through `fail`; obsolete calls are ignored.

Use the existing [stylesheet integration](#integrating-plugin-components) for plugin-owned shadow roots and [theme tokens and cascade layers](theme-architecture.md) for appearance. The host's frame remains core-owned; renderer bodies do not replace it or introduce a separate styling contract.

### Content previews in chat and Files

Plugins can render source as highlighted code, diagrams, or other presentations in chat code blocks, Markdown files, and standalone Files previews. Manual rendering is the default for contributions; plugins may opt into automatic rendering. Every matching renderer has a named header button alongside **Raw**. Clicking a view button selects and activates it, including manual renderers. The buttons stay on one horizontally scrollable row when space is limited.

The last matching automatic renderer in plugin discovery order is the default. Bundled plugins are discovered before installed/project plugins; asynchronous import completion does not change precedence. Later manual renderers do not take over. An explicit renderer choice or **Raw** takes precedence over automatic defaults. **Raw** is always available as unhighlighted source, including when rendering fails.

**Raw** shows source; **Copy** copies source even while a rendered view is visible. Files puts the view buttons beside **Download** and remembers your Raw/rendered preference; rendered Markdown also permits manual renderers in its code blocks. Chat choices are temporary and clear on reload.

Incomplete, truncated, or oversized input is not rendered. Files also limits the size of inline previews. Failed previews fall back to source. Renderers must treat text as untrusted, sanitize output, and avoid executing source. For implementation, see the [Files consumer](https://github.com/jmfederico/pi-web/blob/main/pi-web-plugins/files/pi-web-plugin.ts) and [Mermaid contribution](https://github.com/jmfederico/pi-web/tree/main/pi-web-plugins/mermaid).

Switching views keeps the block's current height until the replacement settles, so a short loading state does not move the transcript. From the preview element, dispatch bubbling, composed `content-layout-pending` while its settled size is not yet in the document, then `content-layout-settled` once that size is committed. Send pending before the next animation frame after the preview mounts; otherwise the host releases the hold on that frame. Leaving the view or calling `fail` also releases it on the next frame, without waiting for settlement. An aborted render that stays selected and has already reported pending keeps the hold until it settles, fails, or the reader leaves. `ContentRendererContributionV5.render` states the same contract.

### Shared Markdown and syntax extensions

Browser v6 plugins can add Markdown syntax shared by chat and host-rendered documents, including Files previews. Plugins that display Markdown can use the host's `pi-web/markdown-rendering@1` capability instead of maintaining a parser. Code fences still use the existing [content-preview pipeline](#content-previews-in-chat-and-files).

Public types `MarkdownExtensionContributionV6`, `MarkdownExtensionToken`, `MarkdownRenderRequest`, and `MarkdownRenderingCapability` are exported from `@jmfederico/pi-web/plugin-api`. Use declarations matching your host version. Require `{ pluginId: "pi-web", id: "markdown-rendering", version: 1 }` when the plugin depends on this feature, so an older host reports the missing capability rather than silently ignoring its syntax.

#### Add syntax

Return `markdownExtensions` in `activate().contributions`, using the public `MarkdownExtensionContributionV6` type. Choose `level: "inline"` for syntax within text or `level: "block"` for standalone blocks.

- `id` is a unique local contribution ID. The first matching extension at each level wins in plugin discovery order, then declaration order; asynchronous module loading does not change precedence.
- `start` returns the earliest possible match as a UTF-16 offset into `source`, or `undefined` when absent. Return an offset inside the string, not `-1`.
- `tokenize` recognizes syntax only at the beginning of its input. Return `undefined` for an incomplete or nonmatching token. `raw` must be the nonempty, exact prefix consumed from `source`; `text` holds its text and optional `data` is opaque plugin-owned data.
- `render` returns presentation HTML as a string, not a Lit template, DOM node, or Promise. Escape untrusted text before interpolating it. Treat tokens and their data as immutable.

All callbacks must be synchronous, deterministic, and free of side effects. Return only complete tokens: streaming input can end before a closing delimiter, and later updates may parse it again. The host may cache sanitized output by extension and exact `raw` text; identical `raw` must produce identical output, including any derived `text` or `data`. Do not depend on machine/workspace context, selection, mutable configuration, time, or network data. Cache reuse does not guarantee that callbacks run once, or on every render.

Native inline code, fenced code, and indented code are protected from syntax extensions. Use `contentRenderers` for code-fence presentations. Doubled backslashes remain escaped; an extension may explicitly recognize other backslash-prefixed syntax, such as `\(...\)`. Version 1 adds new syntax only: it does not expose an arbitrary parser, global parser mutation, or overrides for standard Markdown node renderers. A syntax extension must not claim ordinary Markdown just to replace its rendering.

A thrown error or invalid callback result is logged with the extension ID and callback phase. The host skips that extension for the rest of the current parse, allowing later extensions or ordinary Markdown to handle the source. Synchronous callbacks cannot be interrupted; keep matching and rendering bounded.

Extensions follow [plugin machine eligibility](#remote-machines). When the enabled extensions change, the host refreshes affected rendered content and parser caches. Pass the content's actual `machineId` when using the host renderer.

Browser-only syntax plugins need a browser reload after installation or rebuilding, not a session-daemon restart. Follow the [plugin installation guidance](#install-and-manage) for local development and package installation.

#### Render Markdown in a plugin

Declare the capability in `requires`, resolve it in `start`, and return its template from your view:

```ts
import type {
  MarkdownRenderingCapability, PiWebPluginV6, PluginCapability,
} from "@jmfederico/pi-web/plugin-api";

const markdownCapability: PluginCapability<MarkdownRenderingCapability> = {
  pluginId: "pi-web", id: "markdown-rendering", version: 1,
  parse(value) {
    if (typeof value !== "object" || value === null
        || !("render" in value) || typeof value.render !== "function") {
      throw new Error("Markdown rendering v1 is unavailable");
    }
    return value as MarkdownRenderingCapability;
  },
};

export default {
  apiVersion: 6,
  name: "Markdown notes",
  requires: [markdownCapability],
  activate() {
    let markdown: MarkdownRenderingCapability;
    return {
      start({ capabilities }) {
        markdown = capabilities.resolve(markdownCapability);
      },
      contributions: {
        workspacePanels: [{
          id: "notes", title: "Notes",
          render(context) {
            return markdown.render({
              machineId: context.machine.id,
              text: "# Notes\n\nContent from your plugin goes here.",
              allowManualPreview: true,
            });
          },
        }],
      },
    };
  },
} satisfies PiWebPluginV6;
```

`render({ machineId, text, truncated?, allowManualPreview?, labels? })` synchronously returns a Lit `TemplateResult`. Parsing is deferred until the mounted content is visible; calling `render` alone does not parse. The host applies eligible syntax extensions and code-fence previews, with readable source as fallback on failure. Set `truncated` when the source was cut short, and `allowManualPreview` to offer manual fence renderers. Optional `labels` supplies both `imageOmitted(alt): string` and `table: string` for localized annotations; values are rendered as text.

This capability uses the host's **document policy**: raw source HTML is escaped, images are omitted, and links allow safe external destinations (`http:`, `https:`, and `mailto:`), not workspace-relative navigation. Chat uses the same syntax engine with its own link and image policy, including [workspace file links](#opening-workspace-files-from-chat). Sharing syntax does not make those presentation policies interchangeable.

The existing `pi-web/content-rendering@1.renderMarkdown` API with a caller-supplied `toSafeHtml` remains compatible. It still owns code-preview integration for that caller, but a caller-owned parser does not automatically gain Markdown syntax extensions. Use `markdown-rendering@1.render` for the shared host parser and document policy.

#### Presentation HTML and styles

The host sanitizes extension HTML separately from raw Markdown source. It accepts presentation HTML such as `span`, `div`, and `mark`, plus selected MathML elements and inert SVG geometry. Inline styles accept selected numeric dimensions and literal colours. Scripts, event handlers, custom elements, resource-loading elements, links, SVG references, and animation are removed.

The [presentation sanitizer](https://github.com/jmfederico/pi-web/blob/main/src/client/src/formatting/markdownExtensionHtml.ts) defines the exact element, attribute, class, and style rules; inspect the version matching your host when integrating a renderer. Unsupported markup is removed, so verify the resulting formulas or other output in the browser rather than assuming full library compatibility.

Ship CSS, fonts, and other plugin assets through the existing [stylesheet contribution mechanism](#css-files-and-shadow-roots). Host rendering roots already participate; register any plugin-owned containing shadow root through [stylesheet integration](#integrating-plugin-components). Do not inject stylesheet or resource elements through extension HTML. Sanitization constrains returned markup, not the plugin's JavaScript: install only trusted plugins.

### Contribute file previewers

Browser v6 plugins can contribute `filePreviewers` to the existing Files panel. Use these for file-specific views, including binary formats; use `contentRenderers` for text presentations shared with chat code blocks. A previewer does not need its own file browser or companion backend.

Each previewer declares an `id`, a human-readable `title`, and `fileExtensions` (without leading dots), `mimeTypes` (exact types or `audio/*`-style wildcards), or a synchronous `supports(request)` callback. Extension and MIME selectors are alternatives; `supports`, when supplied, further restricts them. With only `supports`, it decides eligibility. Matching is case-insensitive. Unknown formats may have no MIME metadata, so extension matching is useful.

```ts
export default {
  apiVersion: 6,
  name: "Custom file views",
  activate({ html }) {
    return {
      contributions: {
        filePreviewers: [{
          id: "model",
          title: "3D model",
          fileExtensions: ["mesh"],
          supports: ({ file }) => file.size <= 20 * 1024 * 1024,
          // Manual by default: no rendering or file fetch until selected.
          render({ file, previewFiles: files, fail, helpers }) {
            return html`<my-model-viewer .path=${file.path}
              .files=${files} .signal=${helpers.signal} .fail=${fail}></my-model-viewer>`;
          },
        }],
      },
    };
  },
};
```

The plugin owns `my-model-viewer` in this example. Its component can fetch existing workspace bytes using the supplied file helpers:

```ts
if (files.capabilityVersion !== 1) throw new Error("Workspace download URLs are unavailable");
const response = await fetch(files.downloadUrl(path), { signal });
if (!response.ok) throw new Error(`File load failed: HTTP ${response.status}`);
const bytes = await response.arrayBuffer();
```

This uses the same authenticated file-serving path as downloads, including remote machines. `Content-Disposition: attachment` does not trigger a download when using `fetch()`. For browser media, construct a `Blob` with the appropriate MIME type and revoke its object URL during cleanup. Fetching into a blob loads the whole file; apply a suitable size limit. A companion backend is optional for processing, generated resources, or plugin-managed range streaming; see [binary resources](#binary-resources-and-media-delivery).

Files shows all eligible previewers as named view buttons and keeps **Download** available. Images, SVG, PDF, HTML, and Markdown are contributions from the bundled Files plugin, using the same discovery, selection, and lifecycle API as Audio and third-party previews. Existing text `contentRenderers` are adapted into this file-preview pipeline; their chat behavior and public contribution API remain unchanged. Files itself owns only selection, Raw source, and download fallback. `renderMode: "automatic"` opts into automatic rendering; otherwise selection is explicit. Later matching automatic previewers take precedence over earlier defaults, but an explicit view choice takes priority. Raster images and PDF opt into automatic rendering. SVG, HTML, and Markdown keep Raw as their fresh-browser default; a saved or linked Preview preference activates their registered previewer. Built-in document previewers retain the core size limits, safe file URLs, HTML sandboxing, and native PDF policy. Previewers can handle large files without inheriting the core inline-preview size cap; they must enforce their own limits.

`render` receives a frozen `file` snapshot, the caller’s `previewFiles`, `fail`, and `helpers`, whose `target` names the workspace. Read the previewed bytes through `previewFiles`, which can be a custom source. File previewers and text renderers used as file previews follow the same rule:

- If the caller passes the original, still-active `helpers.files` for the requested machine, project and workspace, the renderer gets its own `helpers.files`, plus `helpers.terminal` and `helpers.prompt` when available. Forwarding `target` preserves these capabilities.
- If the caller passes a custom source or a copy such as `{ ...helpers.files }`, the renderer gets the same target IDs but none of those three handles. Use `await helpers.for(helpers.target)` to access the workspace independently of the preview source.

The host aborts `helpers.signal` when the file, selected view, mounting, or plugin lifetime changes. A preview of a host-issued source also ends with that source: one opened from a composer control's `helpers.files`, for example, is aborted when the user switches chats, along with anything nested in it. Pass `files` from helpers that live as long as the preview should. Stop requests and release media, object URLs, observers, and workers when aborted or disconnected. Report asynchronous failures through `fail(error)`; synchronous failures are caught by the host. Files displays the failure and retains a source/download fallback; failures from obsolete previews cannot replace a newer selection.

For another file-view consumer, require the host capability `{ pluginId: "pi-web", id: "file-previewing", version: 1 }`. Its `listPreviewers(request)` discovers matching views and `renderPreview({ ...request, previewerId, files, fail })` mounts one selected view with the same lifecycle handling. Supply the actual machine and authoritative project/workspace IDs. Require this capability when your plugin must fail explicitly on older hosts rather than run without file-preview support.

The bundled [Audio plugin](https://github.com/jmfederico/pi-web/tree/main/pi-web-plugins/audio) is a complete consumer example. No DOCX conversion is included.

### Highlight additional languages

The bundled **Code highlighting** plugin supplies one **Highlighted** renderer, offered only for languages it supports. Browser v6 plugins can extend it with `syntaxHighlighters` for any language, including languages that PI WEB does not recognize on the server. Match chat fences with `languages` (including aliases) and files with `fileExtensions` (without a leading dot). Adding a grammar expands this renderer's coverage; it does not add a separate renderer choice. Highlighting is available in completed chat fences, Markdown files, and standalone Files previews. **Raw** stays unhighlighted.

Use any tokenizer or grammar bundled with your plugin. The `highlight({ text, helpers })` callback returns tokens synchronously or asynchronously: `{ from, to, kind }`, with UTF-16 offsets into the unchanged source. Ranges must be ordered, non-overlapping, non-empty, and within the source. Unmarked text remains plain. Kinds are `keyword`, `string`, `number`, `comment`, `type`, `function`, `variable`, `operator`, `punctuation`, `property`, `literal`, or `meta`; PI WEB supplies theme-aware colours. Return tokens, not HTML or CodeMirror extensions, so independently bundled parsers do not need to share an editor-library instance with the host.

Plugins should stop asynchronous work when `helpers.signal` is aborted. Oversized input is not sent to highlighters. A failed highlighter leaves source readable and reports the failure. If several grammar contributions match, the last discovered one wins. Highlighting adds no editing, completion, language-server support, or plugin-defined styling.

A plugin can instead provide an independent highlighting system as a `contentRenderers` contribution. Both highlighting renderers remain separate choices when they support the source; the same last-automatic-renderer rule chooses the default. A v6 renderer's `supports(request)` callback can determine eligibility dynamically, and `title` names its view button—for example, **Highlighted** or **Diagram**. Without a title, the host uses the plugin and contribution IDs. V5 and v6 rendering receives the source language, file path, and machine as well as the text (in v6, the machine is `helpers.target.machineId`); v4 renderer inputs retain their original text, signal, and failure callback. The bundled highlighting plugin demonstrates this pattern.

The bundled Mermaid plugin contributes both a **Diagram** renderer and a source grammar for `mermaid` fences and `.mmd`/`.mermaid` files. Its grammar adds **Highlighted** to those sources without loading the diagram engine. Diagram rendering stays manual; **Raw**, **Highlighted**, and **Diagram** retain the same source text. The lightweight grammar colours common Mermaid syntax; it does not validate diagrams.

Older hosts ignore syntax-highlighter contributions; require the host capability `{ pluginId: "pi-web", id: "syntax-highlighting", version: 1 }` when your plugin depends on this feature. This capability exposes `supports()` and `highlight()` for renderers that consume semantic token contributions. See `SyntaxHighlighterContributionV6`, `SyntaxHighlightingCapability`, and `ContentRendererContributionV6` in the [public browser contract](https://github.com/jmfederico/pi-web/blob/main/src/plugin-api.ts).

### Binary resources and media delivery

Use a **resource** to deliver bytes from a plugin's server entry to its browser entry. Resources are general-purpose: generated reports, audio, converted documents, and other binary results use the same transport. Resources provide transport, not viewer registration: pair them with [file previewers](#contribute-file-previewers) when the result belongs in Files. They do not change the core file-preview allowlist.

A server v5 peer can implement `resource` alongside `request` and `openChannel`, or by itself. The callback receives the operation, JSON input, cancellation signal, and host-resolved machine/project/workspace scope. It returns `ServerPluginResourceResponse`: a `Uint8Array` or asynchronous iterable of byte chunks, a `contentType`, and optional `contentLength`. Node readable streams can be used as asynchronous iterables.

```ts
// Server entry: no separate HTTP listener or public port.
export default {
  apiVersion: 5,
  name: "Generated reports",
  activate() {
    return {
      peer: {
        resource({ operation, scope, signal }) {
          signal.throwIfAborted();
          if (operation !== "summary" || scope.kind !== "workspace") {
            throw new Error("A workspace summary was requested outside its scope");
          }
          const body = new TextEncoder().encode(`Workspace: ${scope.workspace.label}\n`);
          return { body, contentType: "text/plain; charset=utf-8", contentLength: body.byteLength };
        },
      },
    };
  },
};
```

In a browser v6 workspace panel, capture the desired scope and feature-detect `resourceUrl`:

```ts
const peer = context.helpers.machine.backend?.forScope({
  kind: "workspace",
  projectId: context.workspace.projectId,
  workspaceId: context.workspace.id,
});
if (peer?.resourceUrl === undefined) throw new Error("Update PI WEB and restart its session daemon to use resources");
const url = peer.resourceUrl("summary", null);
const response = await fetch(url, { signal });
if (!response.ok) throw new Error(`Summary failed: HTTP ${response.status}`);
const summary = await response.text();
```

`resourceUrl()` returns an absolute, browser-ready URL. Use it directly with browser APIs or media elements; do not resolve it again or construct private routes. The URL captures the package revision, machine, and scope. Every load uses normal PI WEB authentication and re-resolves authority on the owning machine, including remote machines. A URL is not a public share link or a bearer credential. Resource URLs from older revisions fail rather than silently invoking new plugin code.

Resource selectors are JSON of at most **4 KiB UTF-8** and appear in the URL. Keep them short and non-secret; URLs can appear in history and logs. Use a normal backend request for large or private inputs, then select a plugin-owned result by a short opaque identifier. Resource callbacks serve GET requests and should not start mutating jobs; browsers may repeat loads or request ranges.

For seeking or partial downloads, the callback receives the optional HTTP `range` string. A plugin may ignore it and return a full `200` response, or implement range handling with `statusCode: 206`, `contentRange`, `contentLength`, and `acceptRanges: "bytes"`. Unsatisfiable ranges use `statusCode: 416` and `contentRange: "bytes */TOTAL"`. PI WEB forwards these fields; it does not seek or slice plugin-owned data. Plugins must validate range requests against their actual resource.

The host streams bytes with backpressure rather than wrapping them in JSON/base64. It validates response metadata and any declared length, cancels work on disconnect or daemon shutdown, and limits resource lifetimes and concurrency. Plugins must honor `signal`, release their own resources, and apply format-specific size and conversion limits. File reads and conversions belong to the plugin: resolve file inputs against the host-provided scope and validate browser-supplied selectors.

Responses are private, uncached, and protected by host-owned MIME and sandbox policies; plugins cannot supply arbitrary HTTP headers, cookies, or redirects. HTML and SVG documents remain sandboxed. Native PDF responses omit the sandbox restriction but retain restrictive CSP and `nosniff`. Inserting fetched HTML into a panel bypasses document isolation: sanitize it before rendering, and never execute untrusted document content.

After upgrading PI WEB for this API, restart the affected session daemon when safe, then reload the browser. Gateways and remote machines must both support resources. This transport does not add resource methods to companion Pi extensions; those continue to use requests and channels.

### Conversations and companion extensions

A server plugin can create a normal, visible Pi conversation, with or without an initial prompt. A companion Pi extension can exchange messages with the backend and use Pi's own APIs to do agent work.

The host PI sessions capability's `run()` accepts optional `model` (an exact `provider/model-id`) and `thinkingLevel` overrides. Omit either to use normal session defaults. Returned handles include effective startup settings when available. The host does not substitute defaults for unavailable overrides: errors with `code: "PI_SESSION_MODEL_UNAVAILABLE"` or `code: "PI_SESSION_THINKING_UNAVAILABLE"` guarantee that no initial prompt was submitted. A caller may explicitly remove the rejected override and try again; other startup errors and completion failures do not provide that guarantee. Scheduled agent tasks uses this contract for its [recorded settings fallback](scheduled-tasks.md#model-and-thinking-overrides).

**The conversation belongs to the user once it is published.** Finishing the initial task, closing the browser, or disposing the initiating plugin does not discard it or stop later user work. Users can continue it like any other conversation.

A messaging connection targets a session already hosted on that machine; it does not open saved sessions automatically. Sending a message is not proof that a companion is installed or that its work succeeded. Integrations must report their own progress and results. Connections have no startup-message replay, and closing a connection does not stop agent work.

### Private session state

Server plugins can keep namespaced JSON state with a conversation through `PI_WEB_HOST_SESSION_STATE_CAPABILITY` (`pi-web.host/session-state`, version 1), exported by `@jmfederico/pi-web/server-plugin-api`. Declare it in `requires` and resolve it in `start({ capabilities })`. Normal capability authority checks and revocation apply; namespaces organize data, not permissions. These private custom entries are separate from browser-public session metadata.

- `read({ projectId, workspaceId, sessionId }, namespace, { signal? })` returns `{ value?: JsonValue, revision: string }`. An absent namespace has no value and revision `""`. Reading hosts a saved session on the owning daemon, making `events.connect` available afterward.
- `write(selection, namespace, { value, inherit, revision }, { signal? })` returns the new snapshot. Pass the revision from `read`; stale writes fail with code `SESSION_STATE_CONFLICT`. Archived sessions reject writes. State is bounded to **64 KiB UTF-8** and **64 levels** of JSON nesting.

Set `inherit: true` to copy the latest state into forks and agent-spawned sessions before their first prompt. `inherit: false` excludes active state from that copy; it does **not** erase history or make inherited transcript content secret. Physical transcript history follows Pi's native fork semantics. Extensions reading entries directly should use the exported `readSessionState(entries, namespace)` helper with entries in native append order; it honors the fork reset marker rather than reviving historical state.

Saved-session writes are durable through Pi's persistence APIs. A blank, unprompted session follows Pi's native persistence lifecycle; a successful state write does not independently guarantee a session file exists. Do not handcraft session JSONL to bypass that lifecycle.

### Explicit project trust

`PI_WEB_HOST_PROJECT_TRUST_CAPABILITY` (`pi-web.host/project-trust`, version 1), from the same server API export, provides `get({ projectId, workspaceId }): Promise<boolean>`. It reports explicit saved/default Pi trust, not the automatic trust Pi grants an empty workspace. Use it when loading plugin-owned project resources that Pi does not recognize itself. Declare and resolve it like other capabilities; normal authority checks and revocation apply.

Both capabilities are generic, not MCP-specific. Older hosts may lack them. Reload the target session daemon to activate newly installed capability code; restarting interrupts active sessions and terminals.

### Companion tools calling a v5 backend

Companion Pi extensions can call the same v5 `peer` handlers as a plugin's browser entry. Import `createCompanionBackend` from `@jmfederico/pi-web/server-plugin-api`; no additional server handler, HTTP listener, or browser panel is needed.

```ts
import { Type } from "@earendil-works/pi-ai";
import { defineTool, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createCompanionBackend } from "@jmfederico/pi-web/server-plugin-api";

export default function (pi: ExtensionAPI) {
  pi.registerTool(defineTool({
    name: "save_bookmark",
    label: "Save bookmark",
    description: "Save a bookmark through the bookmarks plugin",
    parameters: Type.Object({ url: Type.String(), title: Type.String() }),
    async execute(_id, input, signal) {
      const backend = createCompanionBackend(pi.events, "bookmarks");
      const machine = backend.forScope({ kind: "machine" });
      if (machine.request === undefined) throw new Error("Bookmarks backend does not support requests");
      const result = await machine.request("save", input, signal === undefined ? {} : { signal });
      return { content: [{ type: "text", text: JSON.stringify(result) }], details: result };
    },
  }));
}
```

Use the package manifest's stable PI WEB plugin ID and obtain the backend during tool execution or `session_start`, not while the extension factory loads. The helper returns the existing v5 backend interface, with `machineId: "local"` meaning the hosted session's machine, regardless of browser selection. `forScope` accepts machine scope, `{ kind: "project", projectId }`, or `{ kind: "workspace", projectId, workspaceId }`; the host resolves IDs rather than trusting extension-supplied paths. Available request/channel methods follow the active v5 peer's capabilities. Normal JSON bounds, deadlines, cancellation, and revision checks apply; this helper does not add remote transport or retry failed operations.

The matching v5 server entry must be enabled and healthy enough to serve requests. Discovery before daemon backend initialization finishes rejects explicitly. Retained facades stay bound to that backend revision and concrete hosted session; closing or replacing it revokes access and cancels pending work. Native extension reload needs no host reconnect; extensions should still close their own channels during `session_shutdown`.

Outside a supporting PI WEB host, discovery throws rather than falling back to HTTP. Plugin authors decide whether to offer CLI behavior, handle that error, or expose the tool only in PI WEB. Extensions are trusted in-process code; the helper is not a new permission boundary. Update PI WEB and manually restart its session daemon before using the helper in existing deployments.

### Deferring idle session eviction

With [idle runtime eviction](https://pi-web.dev/config#idle-session-runtime-eviction) enabled, a Pi extension can keep its session hosted while it has unfinished background work. Subscribe to `pi-web:session-before-idle-eviction` on `pi.events`. Server plugins already connected to that session's event bus can use the same event.

The event carries `{ idleMs: number, veto: () => void }`. Call `veto()` synchronously if the session needs to stay hosted. The daemon does not await listeners; make the decision from state you already have, before any `await`. A veto skips only the current attempt. The daemon checks again on its next sweep without resetting idle time. Use `session_shutdown` for cleanup; this event is not sent for manual closes, archives, or daemon shutdown.

### Storage and background work

Server plugins receive a persistent `dataDirectory`, separate from installed package code. The directory is shared across that plugin's projects on the machine. Plugins own that directory's data format, migrations, and cleanup. Use [private session state](#private-session-state) instead for values that should follow a conversation.

Requests and channels are bounded and can fail, time out, or disconnect. A successful send does not guarantee delivery, and the host does not automatically retry uncertain work. Long-running jobs should maintain their own state and let the UI reconnect without accidentally starting the job twice.

### Workspace providers

A provider decides which workspaces belong to a project. A primary provider can replace bundled Git for projects it claims. Git is the fallback; without a claimant, the project folder remains usable as a workspace.

Conflicting claims produce a visible error. A provider that claims a project and then fails does not silently hand ownership to another provider. Providers can also offer workspace removal, which runs as a visible terminal operation.

External integrations can send a project-scoped discovery hint through the core CLI on the project's machine:

```sh
pi-web workspaces notify --project ID --plugin git
```

`ID` is the registered project ID, not a filesystem path. `--plugin` identifies the provider (`git` here), which must own the project and accept notifications. Connected browsers re-read the workspace list; the command does not register projects or workspaces.

## Find community plugins

[Find community plugins on the website](https://pi-web.dev/community-plugins). Browse public npm packages tagged with `pi-web.dev-plugin`, then install packages you trust using the steps below. Listings are community-contributed, not reviewed or endorsed. Plugin authors can follow the website's publishing instructions to make their packages discoverable.

## Install and manage

Open **Settings → Packages** and choose the machine to manage. Install, update, or remove Pi packages there. Installed packages and the optional packages shipped with PI WEB share one list, which you can search or filter by status. To install another package, choose **+ Install** and enter an npm package name, Git URL, or local path.

The **PI WEB** switch on a package turns its web plugin on or off. A package with several plugins shows a count instead; select it to change each one. Switches show saved settings, not whether a plugin is running. Failures and required restarts replace the package status. Select a row to see its source, runtime status, and other details. Bundled plugins and plugins without a matching package appear under **Other PI WEB plugins**.

Choose **Check for updates** to ask Pi to look for updates without installing anything. This action appears when the selected machine has user-scope packages, and Settings shows confirmed updates for those packages only. Pi may skip sources it can’t check; no confirmed updates does not mean every package is current. To update a user-scope package manually, select its row and choose **Update**. Update project-scope packages from the project folder using Pi’s package manager.

Relays, Workflows, Session naming, MCP manager, and Private input ship with PI WEB and are automatically provisioned once per agent profile. At session-daemon startup, configured copies follow the running PI WEB installation while preserving resource filters. Once provisioning is recorded, removing a package through **Settings → Packages**, `pi remove`, or manual removal from Pi's package settings keeps it absent across daemon restarts. Reinstall explicitly from **Settings → Packages** if you change your mind; reinstalling does not reset the provisioning record.

### One-time package provisioning

PI WEB keeps a persistent ledger at `$PI_WEB_DATA_DIR/pi-package-provisioning.json`, with `profileDir`, `packageId`, and `provisionedAt` for each record. The timestamp means automatic provisioning was considered complete, not necessarily that the package was installed on that date. At session-daemon startup, for each automatically provisioned package without a record:

- An existing dismissal is migrated, using its original `dismissedAt` timestamp as `provisionedAt`.
- Otherwise, an already configured package is recorded with the current timestamp.
- Otherwise, PI WEB installs the package and records successful provisioning. Failed installs remain unrecorded and retry on a later startup.

After a record exists, PI WEB never automatically recreates an absent package for that profile. Configured copies still receive the source updates described above. The existing `$PI_WEB_DATA_DIR/pi-package-dismissals.json` file remains honored.

**Upgrade caveat:** a package removed only with `pi remove` or manual settings edits before provisioning was recorded can be installed one last time during rollout. Remove it again after that successful install; the new record then prevents future automatic reinstalls. Existing Settings dismissals migrate without reinstalling.

### Activate package changes

| Change | What to do next |
| --- | --- |
| Install a browser-only plugin or theme-only package, or rebuild assets that PI WEB can identify as browser-only | Reload the browser page. For a server-backed plugin with `browserRoot: "."`, only its declared browser module is recognized as browser-only. |
| Install a server-backed plugin, or change its backend, settings, or enablement | Restart the target session daemon to apply the server change, then reload the browser |
| Change ordinary Pi resources such as extensions, skills, or prompts | Run `/reload` in each idle session |
| Change an extension that registers model providers | Follow the separate [provider restart guidance](https://pi-web.dev/config#pi-extension-provider-baseline) |

**Restarting the session daemon may interrupt active sessions and terminals.** Inspect active work first and restart from outside the sessions it hosts. For the native systemd user install:

```sh
systemctl --user restart pi-web-sessiond
```

A browser reload, web/API restart, or Pi's `/reload` does not activate server-plugin changes. Until the daemon restarts, Settings can show different desired and active states. If a distributed package's backend changed, PI WEB serves its last matching UI when it is still cached; otherwise it withholds the UI until the restart. [Local directory installs](#local-development) can use newly built UI with the running backend.

Most plugins are enabled by default. Packages can opt out, and Settings can override the default. Plugin settings live in the normal [PI WEB configuration](https://pi-web.dev/config), not inside the package's installed files. Enablement stays global; server plugins supporting project settings, including Git, can use `plugins.<id>.settings` overrides in the registered project's `.pi-web/config.json`. See [Project plugin settings](https://pi-web.dev/config#project-plugin-settings) for override and restart rules.

### Plugin configuration without a settings UI

Server plugins receive frozen, resolved JSON in `context.settings` during activation. Use `context.resolveProjectSettings(project, signal)` when supporting registered-project overrides. PI WEB owns reading its config files, parsing environment JSON, layering values, and enforcing deployment overrides; plugins must not reimplement those readers.

No configuration UI or registered schema is required. Plugins own defaults and semantic validation of their setting names and values. Core validates the JSON/envelope structure, not plugin-specific meanings. Settings currently edits enablement, not arbitrary plugin settings. Browser-only plugins do not yet receive an equivalent generic settings context.

Generic plugin settings are visible through the authenticated configuration API; do not use them as a secret store. Plugin-owned domain files, such as Workspace Tasks' `.pi-web/tasks.json`, remain separate from PI WEB configuration.

### Local development

Rebuild and reload the tab to try browser changes. Use a dedicated `browserRoot` for browser output, including chunks and stylesheets, and keep backend code outside it. With a package-wide browser root (`.`), PI WEB can recognize the declared browser module as browser-only, but treats other package files as potential backend inputs.

For packages installed from a local directory, including linked checkouts and local-path Pi packages, a browser reload picks up the new UI even if the backend build on disk changed. The previous backend keeps running. If the UI needs a new request or response format, it may fail until you restart the target session daemon. **Settings → Packages** shows when a backend update needs a restart. Restart from outside the daemon’s hosted sessions: this interrupts active sessions and terminals.

The `npm run dev:web` launcher also allows mixed builds for distributed packages by default. Set `PI_WEB_DEV_PLUGIN_PAIRING=0` when launching it to test the normal distributed-package behavior. This does not disable automatic pairing for local directories.

An agent can develop a package anywhere and symlink it into the local plugin directory:

```sh
mkdir -p ~/.pi-web/plugins
ln -s /path/to/plugin-folder ~/.pi-web/plugins/my-plugin
```

If `PI_WEB_DATA_DIR` is set, use `$PI_WEB_DATA_DIR/plugins` instead. No PI WEB rebuild is required. The package must contain its built JavaScript; PI WEB does not compile arbitrary installed plugin source.

## Remote machines

Plugin installation and settings target the machine selected in Settings. A remote plugin's server code runs on that remote machine; its browser UI appears through the gateway.

File, terminal, and peer helpers keep operations on the selected machine. Plugins tied to a particular machine use that machine's own installation. Portable browser-only plugins can reuse a gateway copy; themes remain app-wide and remote theme contributions are ignored.

The gateway and every machine are expected to run the [same PI WEB version](https://pi-web.dev/machines#same-version); mixed versions are unsupported. Plugins can therefore treat the browser host's API version as the version on every machine, and don't need fallbacks for older remote daemons. Still handle failed requests: a machine can be offline or partway through an upgrade. PI WEB reports the failure rather than substituting a gateway backend.

## Included tools and optional packages

- **Terminal** supplies terminals and command runs in one tab. With a workspace selected, it lists that workspace's terminals alongside existing maintenance terminals on the same machine. Without a workspace, it lists only maintenance terminals. **New terminal** creates workspace shells only; maintenance terminals start through actions such as Update and can be continued interactively after completion. Closing a maintenance terminal removes it from every workspace view. Terminal is required in normal operation; disable it only through emergency safe start.
- **Files** supplies file browsing, uploads, and the common previewer chooser. Its image, SVG, PDF, HTML, and Markdown views are ordinary previewer contributions; text-renderer contributions use the same file-preview pipeline. Disabling its panel does not remove other plugins' file helpers.
- **Audio** adds an automatic Files preview for common audio extensions. Its paired backend streams workspace audio and supports single byte ranges for seeking; decoding depends on the browser's codecs. Download remains available when playback fails. This plugin exercises both file-preview contributions and generic backend resources; other previewers can use ordinary file downloads instead. Server-backed plugin changes require a session-daemon restart.
- **Git** discovers Git workspaces and provides status/diff, including [automatic discovery of new worktrees](#automatic-git-worktree-discovery) on supported Git builds. Disabling it leaves the project-folder workspace available unless another provider takes over.
- **Mermaid** uses the default manual mode: choose **Render** to preview `mermaid` fences and `.mmd`/`.mermaid` text files. Its bundled engine runs locally in an opaque-origin sandbox with network access blocked; no diagram service receives your source. One shared engine renders diagrams one at a time and is unloaded after a minute without use; rendered diagrams are shown as static images. Interactive links and external resources are intentionally unavailable. Disable Mermaid in plugin Settings to keep plain code rendering. Only a browser reload is needed after changing this browser-only plugin.
- **Code highlighting** colours completed chat code fences in common languages automatically, including JavaScript/TypeScript, Python, shell, HTML/CSS, JSON, Go, Rust, SQL, and diff. Choose **Raw** to view plain source or **Preview** to restore colours; Copy always copies the source. Unsupported, unlabelled, incomplete, and oversized blocks stay plain. Highlighting runs locally without executing code. Disable Code highlighting in plugin Settings to keep plain code rendering; reload the browser after changing this browser-only plugin.
- **Info** displays machine and PI WEB status without requiring a workspace, adds workspace details when selected, and provides copyable diagnostics.
- **Updates** shows update/restart guidance when relevant and offers a manual update check. Run uses the selected machine's maintenance terminal in `$PI_WEB_DATA_DIR/maintenance` (default `~/.pi-web/maintenance`), whether or not a workspace is selected. Restart buttons use the core machine-lifecycle capability and launch directly, without another dialog; the panel shows their machine, services, and interruption warnings. While preparing the command and opening its terminal, restart buttons on that machine are disabled. Pending feedback ends at terminal acceptance, without tracking the restart itself. Update commands retain the update CLI's confirmation. Execution requires an available Terminal provider on that machine; guidance and Copy remain available without one. See [restarting from PI WEB](config.md#restarting-from-pi-web).
- **Workspace Tasks** turns project commands into runnable buttons.
- **Single-session Relay (beta)** keeps all Relay legs in one conversation while giving each leg a fresh context. See [installation and worktree dispatch](#single-session-relay-beta).
- **Scheduled agent tasks (beta)** is an optional, disabled-by-default package for agent-managed schedules and a read-only **Scheduled tasks** dashboard. See [installation, timezone settings, and execution behavior](scheduled-tasks.md).
- **Private input** is enabled by default. It lets an agent request a secret through an inline form so you can save it to a new file without including its value in the conversation. See [settings, use, recovery, and privacy boundaries](private-input.md).
- **Spanish / Español** and **Swedish / Svenska** are optional interface language packs, included but disabled by default. See [Language packs](#language-packs) to enable them.

### Single-session Relay beta

To try the beta, remove the older **Relays** package (it provides the same commands), then install **Single-session Relay (beta)** from **Settings → Packages**. Enable its web plugin to browse packet files in the read-only **Relays (beta)** workspace panel. Relays are listed by packet modification date, newest first. The **Relay** link on an active session opens its packet directly, even if the session has been renamed.

Use `/relay` to draft a Relay for the current conversation, or `/relay-worktree <goal>` in a registered Git project to draft one for a new conversation. Both approval forms link to a saved copy of the draft charter instead of pasting it into the conversation. If the draft changes, generate a fresh form and approve it again. The saved copies are workspace files, not isolated from users or tools that can write to the packet. The human can also type `/relay-start <name>` to approve the current charter and start in place without a form.

The worktree form also shows the target path, branch, and starting commit. The proposal can follow the project’s conventions or your requested path, branch, and starting revision. The defaults are `<main-checkout>-worktrees/<name>`, `relay/<name>`, and the current checkout’s `HEAD`.

Only **Approve and start** creates the worktree, moves the packet, and starts the Relay. The draft link in the original conversation stops working when the packet moves. Open the charter from the new conversation, where all later legs run. The worktree can be on a different filesystem from the draft. A late dispatch failure can still leave a worktree and branch at the approved destination, even if the packet did not move. Check the reported paths before trying again. If the process stops mid-transfer, the original may be in a `<name>.transfer-…` directory beside the draft. Check whether the destination packet was published before recovering the original. If dispatch has stopped and the destination packet was not published, remove the stale `.session` reservation from the retired packet and restore it to its original name without replacing another draft. If the destination packet was published, recover it there instead: only remove a stale transfer reservation (a `.session` value starting with `!`) after confirming dispatch has stopped. Keep any retired copy until the destination is verified.

#### Handoff limit

A Relay hands off to a fresh context when the current one is nearly full. On a model with a 1M-token window, that is at 850,000 tokens. To hand off sooner, set a token limit in `<active-agent-profile>/relays-beta/config.json` (normally `~/.pi/agent/relays-beta/config.json`):

```json
{ "handoffTokens": 250000 }
```

The Relay hands off at this limit or when its context is nearly full, whichever comes first. The limit applies to every Relay that uses the profile. It is checked after each completed turn, so usage can pass it slightly.

Leave enough room for real work. Each leg starts by loading instructions and the Relay packet, so a very low limit can cause repeated handoffs with little progress.

Edits apply from the next turn, including in an active Relay. Remove `handoffTokens`, or set it to `null` or `""`, to use only the nearly-full rule. An invalid value shows an error notification and is ignored until you fix it.

To override the file, set `PI_WEB_RELAY_HANDOFF_TOKENS` to a whole number and restart the session daemon. An empty variable is treated as unset.

### Project Tree (beta)

Browse projects, workspaces and sessions together in one tree, as an alternative to the Standard sidebar. It is off by default. While it is a beta, its look and behavior may change between releases; the [sidebar panel API](#primary-sidebar-panels) it uses is stable.

Enable `project-tree` in **Settings → Packages** and reload the browser; no session-daemon restart is needed. Then choose the **Project Tree (beta)** icon at the bottom of the sidebar. Disabling it brings back Standard if Standard is enabled.

- **Open:** the tree loads the selected branch first. Expand other projects and workspaces to load their lists. Select a workspace by its name to show its sessions. Select the active workspace’s name again to collapse or expand the branch without leaving the current session. Use the chevron to expand or collapse any branch without selecting it, or the plus button to start a session there.
- **Inspect delegated work:** expand **Agent subsessions (N)** below a session without opening its chat. The count covers direct tracked children in this view. A collapsed group shows activity, unread updates and requests for input from hidden descendants. A link to a child opens the right view and expands its ancestors.
- **Find forks and clones:** they stay visible under the nearest visible ancestor, or at the top level if the parent is missing or in the other view. Independent sessions appear at the top level.
- **Reorder:** drag project names, workspaces within a project, or pinned sessions within a workspace. Only current sessions without a known parent can be pinned. Their descendants move with them. On touch, press and hold before dragging. You can also use **Move up** or **Move down** in **⋯**. Changes carry over to the Standard sidebar.
- **Follow activity:** session rows show activity, unread state and [indicators from plugins](#add-indicators-to-session-list-rows), including in workspaces you haven't opened.
- **Manage:** open **⋯** on any row to copy its details or manage it, even in the background. To remove a workspace, open its project first. Open **Archived sessions** to load that workspace’s archive. Under **Select sessions**, only checked rows are archived or restored. Collapsing a group leaves its checks unchanged. Use **Clean Up Sessions** in the Actions palette for rule-based cleanup.
- **Refresh:** **Refresh tree** rereads expanded branches in their active views. Closed branches refresh when reopened. Previously loaded rows may remain visible during a read. If it fails, use **Retry** on the affected list.
- **Keyboard:** **Focus Sidebar** (`w` then `b`) starts on the visible current session or the first project. Up, Down, Home and End move between rows. Left and Right collapse, expand, or move between parent and child rows. Enter or Space activates a row, and Tab reaches its controls.

### Language packs

Enable `language-spanish` or `language-swedish` in **Settings → Packages** on the gateway machine, then reload the browser. These are browser-only plugins; no session-daemon restart is needed.

In **Settings → Language and region**, select **Spanish** (`es`) or **Swedish** (`sv`) as the interface language and apply it to this browser. Language names follow the current interface language. You can enable both packs and switch between them. Browser or gateway language defaults can also select an enabled pack.

The packs translate PI WEB's interface and bundled plugin labels, not conversations, model responses, file contents, or third-party plugins. Missing translations fall back to English. Regional formats, time zone, and clock preferences remain independent of interface language. Disabling a pack and reloading restores English fallback when that language is requested.

### Automatic Git worktree discovery

New worktrees can appear without a browser reload or loss of the current conversation or draft. On Git builds supporting native config-based named hooks (introduced in Git 2.54), the bundled Git provider registers a local `post-checkout` hook. Existing hook scripts and `core.hooksPath` are preserved, and notification failures do not fail Git operations.

Running dev and production on the same repositories? Docker dev handles this automatically. For other setups, see [running multiple instances](https://pi-web.dev/config#git-instance-namespace).

`workspaceDiscoveryHooks` defaults to `true`. See [Git hook opt-out configuration](https://pi-web.dev/config#git-worktree-discovery-hooks) to disable it globally or per project. Setting changes require a manual session-daemon restart, which can interrupt active sessions and terminals; a browser reload is insufficient.

Unsupported Git builds are left untouched, and `git worktree add --no-checkout` skips the notification. When hooks are skipped, disabled, or unavailable, discovery catches up on browser focus, navigation, manual refresh, or reconnect.

### Workspace Tasks

Create `.pi-web/tasks.json` in a project:

```json
{
  "version": 1,
  "tasks": [
    { "id": "app.start", "title": "Start app", "command": "npm run dev" },
    { "id": "db.reset", "title": "Reset database", "command": "npm run db:reset", "confirm": true }
  ]
}
```

Open the **Tasks** tab to run a command in a workspace terminal. These command buttons are separate from [scheduled agent tasks](scheduled-tasks.md), which dispatch conversations. Tasks can also have a `description`. Review commands before running them, especially in shared repositories. Disabling the plugin hides the tab without changing the project file.

### Workflows

Select **+** next to **Workspaces** to open **New worktree** in **Create manually** mode. Both modes are also available in the action palette and share a **Starting point** field. It defaults to `HEAD` (the main workspace's current commit).

- **Create manually:** Enter a worktree name. PI WEB suggests a new branch and shows the path under the project's default worktree folder. You can edit the branch or use **Change location** to browse folders or enter a full path on the project's machine. PI WEB creates the worktree and refreshes the list without starting an agent. Choose **Go to worktree** to open it or **Close** to stay where you are. The project must be registered at a Git checkout root. An existing branch name is rejected, not reused.
- **Ask an agent:** Describe the task. The agent uses your description to name the worktree and its new branch. PI WEB sends `/worktree` in a new conversation in the main workspace. Choose **Go to conversation** to open it or **Close** to stay with your current conversation and draft. If you've set a worktree parent folder, the panel shows it and passes it to the agent. Otherwise the agent follows the project's conventions. If dispatch cannot be confirmed, check Sessions in the main workspace before trying again. A started conversation does not mean the worktree is ready.

Manage the parent folder in **Project settings…** or in the machine's [Default worktree folder](config.md#default-worktree-folder) setting. Changing the location in **New worktree** does not change either setting. Both modes use the Workflows server plugin on the selected machine.

You can also use `/worktree` directly in a conversation with the free-form hint **Purpose and/or base branch**:

```text
/worktree fix login redirects
/worktree add search based on origin/main
```

The prompt asks the agent to create a worktree named for your purpose, using the requested base or the current worktree's HEAD. If you give no purpose or description, the agent asks for one.

Workflows follows the [one-time package provisioning](#one-time-package-provisioning) rules for the active agent profile. Its web plugin is enabled by default. After installing or updating its server-backed web plugin, restart the target session daemon when safe and reload the browser. Disable **Workflows** in **Settings → Packages** and restart the target daemon when safe to hide the shortcut while keeping `/worktree`. To remove its prompts as well, remove the package in **Settings → Packages** and run `/reload` in each idle conversation. Removal is remembered across daemon restarts; reinstall from **Settings → Packages** if you change your mind, then reload idle conversations and the browser.

### Relays

The shipped Relay package adds `/relay` for the current checkout and `/relay-worktree` for a fresh worktree. It clarifies a goal and boundaries with you, then starts only after explicit approval. Fresh sessions record progress and hand off until the goal is reached or human help is needed. Project instructions and skills govern the work, and completion requires a fresh-context review.

The read-only **Relays** tab lists saved packets under `.pi-web/relays/` and shows their goal, current baton, history, and any recorded decisions. It does not start or edit a relay. A session-list indicator opens the associated packet on that conversation's machine and workspace, including custom packet locations inside the workspace. Older sessions without public Relay metadata have no indicator.

Relay follows the [one-time package provisioning](#one-time-package-provisioning) rules for the active agent profile. Once recorded, removal through **Settings → Packages**, `pi remove`, or manual package-settings edits persists across daemon restarts. Reinstall from **Settings → Packages** if you change your mind. Disabling just the Relays plugin hides its tab and row indicators but leaves its agent resources available.

## Pi extension dialogs

Pi extensions can ask for confirmation, a selection, or text input. PI WEB shows these questions inline in the conversation, including during session startup or while a tool is waiting. They remain answerable after a browser reload, and the first answer wins across tabs.

Dialogs use the extension's timeout and the host's configured [dialog timeout](https://pi-web.dev/config#extension-dialogs). Aborting work, replacing a runtime, or reloading extensions closes the relevant outstanding questions. Answered cards are browser-local and need not survive a reload. If you reload during startup, find the live conversation in Sessions and open it to answer its pending questions.

These three dialog methods are supported; other Pi extension UI surfaces, such as custom editors and widgets, are not. An extension should not assume every UI feature works just because `hasUI` is true.

### Extension tree commands

Pi extension commands can rewind with `ctx.navigateTree()` and fork with `ctx.fork()`, including follow-up work using the fresh `withSession` context. These operations run independently of browser connections. Rewinds refresh the viewed conversation; forks appear in Sessions for you to open. Other viewers keep their own selection and unsent drafts.

Extension tree commands preserve this browser's unsent draft; prepared text from these commands is not shown in the web UI. The web UI's **Go back** action restores a selected user message directly into the editor and asks for confirmation before replacing a nonempty draft. Going back to other messages preserves the draft without a replacement warning.

Extension idle/reload actions are supported. `ctx.newSession()` and `ctx.switchSession()` report that they are unsupported; use the web UI for those actions. Other terminal editor and widget APIs remain unsupported.

### Pi Markdown transformers

PI WEB applies a session's `pi.registerMarkdownTransformer()` chain to completed and historical user text, assistant text, and assistant thinking. Transformations run in the session daemon before browser Markdown sanitization and code-fence previews; file previews are unaffected. Original session content and **Copy message** stay unchanged. Code-fence Raw/copy controls use the transformed fence source.

Live partial responses remain untransformed until completion, including after reconnect. Transformers receive `isStreaming: false` and a fixed `availableWidth: 80` (a compatibility approximation, not browser geometry). Empty transformed parts are hidden, but their message row remains. Failed transformers are logged and skipped; later transformers receive the last successful result. Keep transformers synchronous and cheap, since history reads also invoke them.

## Agent development

Start with the public contracts and a working example below. Keep API and lifecycle details here; the [human-facing guide](https://pi-web.dev/plugins#agent-development) provides the prompt for requesting a plugin.

### Where to implement

Use the smallest example that fits. Source links below track development on `main`; **use the tag or installed declarations matching your PI WEB version** when implementing against a release.

| Need | Start here |
| --- | --- |
| Browser contributions and helpers | [`plugin-api.ts`](https://github.com/jmfederico/pi-web/blob/main/src/plugin-api.ts), published as `@jmfederico/pi-web/plugin-api` |
| Server lifecycle, peers, providers, and host capabilities | [`server-plugin-api.ts`](https://github.com/jmfederico/pi-web/blob/main/src/server-plugin-api.ts), published as `@jmfederico/pi-web/server-plugin-api` |
| A small browser plugin | [Info](https://github.com/jmfederico/pi-web/tree/main/pi-web-plugins/info) |
| A standalone browser/server package | [Workspace-provider example](https://github.com/jmfederico/pi-web/tree/main/examples/workspace-provider-plugin) |
| A production workspace provider and paired UI | [Git](https://github.com/jmfederico/pi-web/tree/main/pi-web-plugins/git) |
| Package discovery rules and diagnostics | [Plugin catalog](https://github.com/jmfederico/pi-web/blob/main/src/server/piWebPluginCatalog.ts) |

The current contracts are **browser API v6** and **server API v5**. Browser v5 retains its original types and behavior. Browser v4 and server v3 remain supported with a once-per-plugin deprecation diagnostic; no removal date is set. Other versions are unsupported. Capabilities have independent versions: a compatible older entry can declare and resolve a new capability without changing its entrypoint version. See [shared browser helpers](#shared-browser-helpers) for migration and target rules.

### Host-provided UI styles

**Styling is mostly experimental.** The [initial theme styling contract](theme-styling-contract.md) supports specific conversation, choice, navigation-row, composer-control, and popup/menu hooks. Other shared classes, theme properties, visual design, and layout may change between releases; test custom styling when upgrading PI WEB.

Plugins with a reorderable Lit list can request `{ pluginId: "pi-web", id: "list-reorder", version: 1 }` and resolve `ListReorderCapabilityV1` in `start`. Use one controller per scroller. When `supportsScopedLists` is true, `itemList` can return the active list while `listSelector` identifies the shared scroller. Provide the active list’s items in display order and use row and group IDs unique within the scroller. For a tree whose branches can be tall, mark the row headers as drop targets to keep the indicator attached to the row being crossed. Mark draggable rows with `data-reorder-id`; use `data-reorder-group-id` to extend a row's drop boundary over its visible descendants. Apply `rowClass(id)`, forward pointer down and lost capture to the controller, and check `consumeClick()` before activating a row. Render `announcement` in a live status region and enable shared UI styling in the list's shadow root. The controller handles pointer and long-press gestures; the plugin decides what's reorderable, persists drops in `onDrop`, cancels stale gestures when the list changes, and supplies a keyboard alternative.

Plugins can reuse the host's button, select, toolbar, tab, and file/tree-row styles without receiving CSS text or creating stylesheet elements. The shared bundle also styles the activity indicators and label links that sidebar panels can render. Request `{ pluginId: "pi-web", id: "stylesheet-integration", version: 1 }`, resolve it in `start`, and opt each participating shadow root into the single shared UI bundle. See [integrating plugin components](#integrating-plugin-components) for the complete capability setup.

For Lit, call once in the component constructor:

```ts
styles.createController(this, { sharedUi: true });
```

For plain DOM, register on connection and release on disconnection:

```ts
const release = styles.registerRoot(shadowRoot, { sharedUi: true });
// On disconnect:
release();
```

The host compiles one shared sheet on demand, adopts it before contributed theme/plugin sheets, and removes it when the last shared-UI registration for that root is released. The same sheet serves existing and later roots; theme changes do not remove these defaults. A registration without `sharedUi: true` receives contributed stylesheets only. The bundle contains shared primitives, not shell or chat layouts. No private client imports or additional plugin manifest fields are needed.

The current bundle provides these native HTML patterns:

| Pattern | Classes and states |
| --- | --- |
| Button | `button.ui-button`; optional `ui-button--compact`, `ui-button--icon`, `ui-button--primary`, or `danger`; native `disabled` |
| Select | `select.ui-select`; preserve its native label and change handling |
| Toolbar | `.ui-toolbar`, optionally `ui-toolbar--primary`; group controls with `.ui-toolbar-group` and label areas with `.ui-toolbar-title` |
| Trailing group boundary | Add `ui-toolbar-group--bounded` when a group meets empty bar space, not the bar's edge |
| Tabs | `.ui-tabs` containing `button.ui-button.ui-tab`; optionally `ui-tabs--primary` for main navigation; nested groups can use `.ui-toolbar-group` |
| Active tab | `.selected`, `aria-current="page"`, or `aria-pressed="true"` on the tab button |

Toolbars and tabs use compact 32px controls by default. Primary variants use 44px controls. Control dimensions stay consistent across input types; use available viewport or container space, not touch capability, for responsive sizing. Icon-only buttons need an accessible name. Keep grouped controls gapless and let the shared styles provide separators and hover/focus states. Use existing `--pi-*` colour tokens in plugin-specific content styles so theme changes continue to propagate through shadow roots.

The shared bundle also provides compact file/tree lists:

```html
<div class="ui-file-list">
  <button type="button" class="ui-button ui-file-row selected" style="--depth: 1" aria-current="page" title="src/main.ts">
    <span class="ui-file-leading" aria-hidden="true"><!-- file icon or disclosure chevron --></span>
    <span class="ui-file-label">main.ts</span>
    <span class="ui-file-meta">M</span>
  </button>
</div>
```

File rows are gapless and **32px high for every pointer type**, intentionally remaining compact on touch devices too. The leading slot is 16px wide; integer `--depth` adds 16px indentation per level. `.ui-file-label` truncates long names; provide the full path through `title`. `.ui-file-meta` is optional trailing metadata. Use `.selected` or `aria-current="page"` for the active file, and `aria-expanded` on folder buttons. The Files and Git plugins use this pattern without sharing their controllers or viewer layout.

These are appearance patterns: the plugin still owns events, selection, keyboard navigation, and ARIA semantics. Styling a row as tabs does not implement an ARIA tab widget. Do not deep-import client source files. Menu, form, and dialog styles are not currently included in the shared bundle. You can target internal selectors through [contributed CSS files](#css-files-and-shadow-roots), but those selectors and markup may change between releases.

In browser API v6, place a `<shortcut-hint>` inside a control to show its resolved shortcut while the shortcut leader is pending. Use `runtimePluginId` and `html` from `activate(context)` to reference the action you registered, including on federated machines:

```ts
html`<shortcut-hint action=${`${runtimePluginId}:your-action`}></shortcut-hint>`
```

The badge is decorative and does not register or invoke an action. Shared `.ui-button` styles position it; see [shortcut hints](https://github.com/jmfederico/pi-web/blob/main/docs/ui-primitives.md#shortcut-hints) for other controls.

Stylesheet integration works with supported browser APIs v4, v5 and v6. Its capability version describes the integration interface, not a stable set of CSS classes or a promise of unchanged appearance. Shared styling follows the running PI WEB frontend after reload. The earlier unreleased `ui-styles` CSS-text capability has been replaced by this root opt-in.

### CSS files and shadow roots

Contribute CSS files to customize the document and participating host or plugin shadow roots. This builds on the shared UI patterns above and inherited `--pi-*` custom properties; it does not require a separate option for each styling choice. Only the hooks listed in the [theme styling contract](theme-styling-contract.md) are supported selectors. Other internal host classes, component names, and markup are **not stable selectors**: you may target them, but test your CSS when upgrading PI WEB. CSS changes presentation, not behavior or component structure.

With browser API v6, add `stylesheets` to the object returned by `activate().contributions`:

```ts
import type { PiWebPluginV6 } from "@jmfederico/pi-web/plugin-api";

export default {
  apiVersion: 6,
  name: "Custom appearance",
  activate: () => ({
    contributions: {
      stylesheets: [{
        id: "controls",
        url: new URL("./controls.css", import.meta.url).href,
        order: 1100,
      }],
    },
  }),
} satisfies PiWebPluginV6;
```

For example, `controls.css` can style native controls inside integrated roots:

```css
.ui-button {
  border-radius: 6px;
}

/* Relative to controls.css, not the page or JavaScript module. */
.my-plugin-logo {
  background-image: url("./images/logo.svg");
}
```

Each runtime file has an `id` unique among its plugin's contribution IDs (or within its theme's stylesheet list), an absolute HTTP(S) `url`, and optional finite numeric `order` (default `1000`). [Declarative themes](#css-first-themes) use browser-root-relative `path` values instead; the gateway supplies their URLs. Lower orders are adopted first; ties sort lexically by qualified ID, independently of network completion. Normal CSS cascade, specificity, layers, and importance still apply. Contributed sheets follow a root's own adopted sheets; this is not a promise that every selector wins.

Ship the CSS and referenced assets under the plugin's browser-public root. Use module-relative URLs rather than hard-coded PI WEB routes so nested deployments work. Configure your bundler to emit a CSS **file**, not a JavaScript CSS module or data URL; with Vite, `new URL("./controls.css?no-inline", import.meta.url).href` prevents small files from becoming data URLs. Inline CSS contributions and runtime `@import` are unsupported: bundle imports into each contributed file before shipping. Relative resource URLs resolve against the final CSS response URL, including redirects. Fragment-only references such as `url(#filter)` remain local SVG references. Cross-origin files need the usual browser CORS permissions.

Plugin-level files apply while the plugin is active and eligible on the selected machine, after successful `start`. Files inside a theme apply only to the resolved selected theme. Theme changes, automatic light/dark switching, and plugin unload remove inactive sheets from every registered root; pending obsolete loads are cancelled. Each active URL is fetched and compiled once, shared across roots, and released when no active contribution references it. Existing and later-registered roots receive the same sheets.

Loading is asynchronous. Requests require a successful HTTP response with `Content-Type: text/css`, are limited to **15 seconds and 2 MiB per file**, and reject runtime imports or invalid resource URL syntax. Failures appear in the browser console with the contribution ID and URL in the error chain; ordinary plugin and selected-theme failures are reported separately. Ordinary plugin files publish independently; a failed plugin file does not block the selected theme. A theme's files publish together only when all are ready, keeping the previous committed palette on failure. The next publication retries failed files without reloading successful active files. Standard browser CSS parsing still governs individual invalid declarations.

#### Integrating plugin components

The document, host shadow roots, and bundled plugin-owned shadow roots participate already. External plugins choose their depth: register every root for direct rules, register just a top-level root and map inherited variables into internal or third-party components, or do not participate. A rule cannot cross another shadow boundary without participation at that root. Unregistered descendants can still inherit custom properties. There is no automatic root discovery or `attachShadow` patching.

Request the `stylesheet-integration` v1 capability, then pass its value to your components. It handles both contributed files and optional shared UI injection. The public import supplies types only; no private client import is needed.

```ts
import type {
  PiWebPluginV6, PluginCapability, StylesheetIntegrationCapabilityV1,
} from "@jmfederico/pi-web/plugin-api";

const stylesheetIntegration: PluginCapability<StylesheetIntegrationCapabilityV1> = {
  pluginId: "pi-web", id: "stylesheet-integration", version: 1,
  parse(value) {
    if (typeof value !== "object" || value === null
        || !("registerRoot" in value) || typeof value.registerRoot !== "function"
        || !("createController" in value) || typeof value.createController !== "function"
        || !("subscribe" in value) || typeof value.subscribe !== "function") {
      throw new Error("Stylesheet integration v1 unavailable");
    }
    return value as StylesheetIntegrationCapabilityV1;
  },
};

export default {
  apiVersion: 6,
  name: "Participating panel",
  requires: [stylesheetIntegration],
  activate({ html }) {
    return {
      start({ capabilities }) {
        definePanel(capabilities.resolve(stylesheetIntegration));
      },
      contributions: {
        workspacePanels: [{
          id: "example", title: "Example",
          render: () => html`<my-styled-panel></my-styled-panel>`,
        }],
      },
    };
  },
} satisfies PiWebPluginV6;
```

For Lit, implement `definePanel` alongside that plugin and call `createController(this, { sharedUi: true })` once in the constructor. The controller registers after Lit creates the shadow root, releases it on disconnect, and registers again on reconnect:

```ts
import { LitElement, html } from "lit";

function definePanel(styles: StylesheetIntegrationCapabilityV1) {
  if (customElements.get("my-styled-panel")) return;
  customElements.define("my-styled-panel", class extends LitElement {
    constructor() {
      super();
      styles.createController(this, { sharedUi: true });
    }
    render() {
      return html`<button class="ui-button">Example action</button>`;
    }
  });
}
```

For a framework-independent alternative, use `registerRoot(root, { sharedUi: true })` and keep its cleanup function. A retained closed root works too; open roots are not required:

```ts
function definePanel(styles: StylesheetIntegrationCapabilityV1) {
  if (customElements.get("my-styled-panel")) return;
  customElements.define("my-styled-panel", class extends HTMLElement {
    private readonly root = this.attachShadow({ mode: "closed" });
    private releaseStyles: (() => void) | undefined;

    constructor() {
      super();
      const button = document.createElement("button");
      button.className = "ui-button";
      button.textContent = "Example action";
      this.root.append(button);
    }
    connectedCallback() {
      this.releaseStyles?.();
      this.releaseStyles = styles.registerRoot(this.root, { sharedUi: true });
    }
    disconnectedCallback() {
      this.releaseStyles?.();
      this.releaseStyles = undefined;
    }
  });
}
```

Use one of these `definePanel` implementations, not both. Pass the capability to nested participating components as well. If a framework injects it after connection or replaces it, release any old registration and register the current root with the new value. Do not create repeated Lit controllers on property updates. Releasing registrations on disconnect prevents the host from retaining abandoned roots; each independent registration needs its own cleanup. The bundled [Files components](https://github.com/jmfederico/pi-web/tree/main/pi-web-plugins/files) show delayed capability injection and nested Lit roots; [Relay](https://github.com/jmfederico/pi-web/tree/main/pi-packages/relays) uses plain DOM lifecycle hooks.

#### Reacting to stylesheet changes

Components that copy computed CSS values into a canvas or another rendering system can use the same capability's `subscribe` method:

```ts
const releaseRoot = styles.registerRoot(root);
refreshFromComputedStyles();
const unsubscribe = styles.subscribe(() => refreshFromComputedStyles());

// On disconnect, unsubscribe before releasing the root.
unsubscribe();
releaseRoot();
```

Listeners run synchronously after a changed active stylesheet list has been adopted in every registered root, including removal and successful files from a partly failed update. Initial subscription, root registration, unchanged publications, and obsolete loads do not notify. Read initial values after root registration. Listener failures are logged without blocking other subscribers. Release subscriptions on disconnect and subscribe again on reconnect or capability replacement. This signal covers PI WEB stylesheet publication, not arbitrary DOM/CSS mutations, media-query changes, or completion of font/image loading.

### File icon themes

Files and Git display extension-specific shapes from one selected icon theme in a single muted tone. The active colour theme supplies the grey for both light and dark appearances. Git shows change status through filename colours and status labels in both list and tree views. Material icons are bundled locally by default, using the pinned npm package at build time rather than a tracked SVG collection. Choose an icon theme or generic file icons in **Settings → Appearance → File icons**. This choice belongs to the current browser, not the gateway configuration.

Browser API v6 plugins can contribute complete sets through `fileIconThemes`:

```ts
fileIconThemes: [{
  id: "my-icons",
  name: "My icons",
  file: { url: new URL("./file.svg", import.meta.url).href },
  files: [{
    filenames: ["Dockerfile"],
    icon: { url: new URL("./docker.svg", import.meta.url).href },
  }, {
    extensions: [".ts", ".tsx"],
    icon: {
      url: new URL("./typescript.svg", import.meta.url).href,
    },
  }],
}]
```

`file` is the fallback asset. Matching uses only the basename, without reading file contents: exact filenames win over extensions, longer extensions win over shorter ones (such as `.d.ts` before `.ts`), and declaration order breaks ties. Matching is case-insensitive. Directory disclosure arrows are unchanged. Asset URLs must be absolute HTTP(S) URLs. Use SVGs with transparent backgrounds and recognisable alpha silhouettes; other transparent browser image formats work too. Opaque fills become solid shapes, regardless of their original colours. Bundle assets under the plugin's browser-public root and use module-relative URLs; with Vite, prevent small assets becoming data URLs. Icons render as decorative CSS alpha masks, never injected SVG markup, and failed image loads fall back to the generic file icon. Remote assets require CORS and depend on network access and the deployment's content security policy; bundled assets avoid third-party requests.

Like colour themes, icon themes are app-wide and only gateway contributions are used. A missing selected theme temporarily falls back to Material without erasing the browser choice. Plugins consuming the selected icons can require `{ pluginId: "pi-web", id: "file-icons", version: 1 }` and use its `FileIconsCapability`: `resolveIcon(path)` returns the current mask asset URL or `undefined` for generic icons, and `subscribe(listener)` reports selection, colour-scheme, and contribution changes. Unsubscribe on disconnect and subscribe again on reconnect or capability replacement.

### CSS-first themes

Themes extend the built-in base theme: they can supply layout and control rules as well as palette properties. The base provides the default shell, responsive layout, shared controls, and transcript presentation in the `pi-web-base` cascade layer. Normal unlayered theme rules override those defaults. A supported contract covers conversation, choice, project/workspace/session navigation-row, composer-control, and popup/menu hooks; specialised local component/plugin styles outside that boundary are still being migrated. See [theme architecture](theme-architecture.md) for composition, examples, and current limits.

Declare new themes as static package metadata. A theme-only package ships CSS and assets without browser JavaScript or a server module. The gateway reads themes without evaluating package code and includes its default-theme details and CSS in the initial page. Details include the associated light/dark pair; both variants' CSS are included for Auto. The app can show that palette while a different browser preference loads through an ordinary request. Appearance settings fetch the full inventory once per dialog, with explicit retry on failure and HTTP caching across requests. Built-in palettes use the same declarative mechanism and retain their `themes:*` IDs.

For example, ship this `package.json` alongside `assets/dark.css` and `assets/light.css`:

```json
{
  "name": "pi-web-ocean-themes",
  "version": "1.0.0",
  "files": ["assets"],
  "piWeb": {
    "plugins": [{
      "id": "ocean-themes",
      "browserRoot": "assets",
      "themes": [{
        "id": "ocean-dark",
        "name": "Ocean Dark",
        "colorScheme": "dark",
        "stylesheets": [{ "id": "palette", "path": "dark.css" }]
      }, {
        "id": "ocean-light",
        "name": "Ocean Light",
        "colorScheme": "light",
        "stylesheets": [{ "id": "palette", "path": "light.css" }]
      }],
      "themePairs": [{
        "id": "ocean",
        "name": "Ocean",
        "light": "ocean-light",
        "dark": "ocean-dark"
      }]
    }]
  }
}
```

Theme and pair declarations require `id` and `name`, and accept optional `description` and finite numeric `order`. Themes also require `colorScheme` (`light` or `dark`) and a nonempty `stylesheets` list. Each stylesheet requires a local `id` and a `path` relative to `browserRoot`, with optional finite numeric `order`. Local IDs begin with a lowercase letter and contain only lowercase letters, digits, dots, or hyphens. Theme and pair IDs must be distinct within an entry; stylesheet IDs must be distinct within each theme. Pair members must reference local themes with matching light/dark schemes.

Keep paths inside the browser-public root, without leading slashes, backslashes, empty segments, `.` or `..` segments. Everything in `browserRoot` is public; ship only intended assets. The gateway supplies qualified theme IDs such as `ocean-themes:ocean-dark` and default/enforced policy. Initial delivery contains only the default selection, or Classic while a legacy runtime default awaits browser activation. `GET api/theme?themeId=…&auto=…` supplies another selection on demand, and Appearance settings use `GET api/themes` for the complete enabled picker inventory. Metadata responses support private HTTP caching with ETag revalidation. It supplies revision-path stylesheet URLs so relative CSS fonts and images use the same immutable asset revision. Keep those assets under the same root, and bundle CSS imports before shipping. Theme-only changes need a browser reload, not a session-daemon restart.

#### Loading-screen colours

Add an optional `loadingScreen` object to each declarative theme:

```json
"loadingScreen": {
  "background": "#071923",
  "foreground": "#e4f5ff",
  "logo": "#60d7ee"
}
```

All three values are required when the object is present. Use opaque `#RGB` or `#RRGGBB` colours; other CSS values are rejected. Choose readable foreground/background contrast for startup errors and a clearly visible logo colour. The activity line uses the logo colour too.

These colours appear in the initial HTML before JavaScript runs, without another browser request. The loader follows the gateway's delivered default (Classic when a legacy runtime default is unavailable), not a browser-local theme choice. Auto follows the device scheme using each pair member's contribution. A theme without a contribution keeps system background/text colours and the default teal mark, or purple on development deployments. Stable deployments use the contributed logo colour. Development deployments keep the logo and activity line purple regardless of the theme; contributed background and foreground colours still apply. Forced-colour modes retain system colours.

PI WEB owns the logo, layout, and sweeping activity-line animation; reduced-motion preferences keep the line static. Loading-screen contributions support colours only, not CSS rules, assets, or scripts.

#### Migrating runtime themes

Browser `activate().contributions.themes` and `themePairs` are deprecated but remain supported, with a browser-console deprecation warning. V5 and v6 runtime themes still use CSS stylesheet URLs; v4 themes retain their required `tokens: ThemeTokens` contract and cannot declare stylesheet contributions. Existing token palettes continue to work through semantic-property fallbacks, and switching away clears their overrides. Runtime themes require browser activation and cannot benefit from early static discovery.

Move theme and pair metadata into the same entry's `piWeb.plugins[]` declaration. Replace stylesheet `url` expressions with `path` values relative to `browserRoot`, and ship the CSS and referenced assets there. Convert v4 tokens into CSS custom properties. Preserve the plugin ID and local theme/pair IDs to keep saved choices valid, and remove the old runtime registrations rather than registering the same themes twice. Remove `module` only if the browser entry has no other work; remove `serverModule` only if no backend is needed.

Put palette custom properties on `:root` so they inherit into shadow trees; use ordinary selectors in the same file for direct rules in participating roots.

`dark.css` might start with:

```css
:root {
  --pi-bg: #071923;
  --pi-surface: #102b38;
  --pi-text: #e4f5ff;
  --pi-accent: #60d7ee;
}
```

#### Semantic appearance properties

Themes can override these properties independently of the base palette:

| Properties | Purpose |
| --- | --- |
| `--pi-font`, `--pi-mono` | UI and code font-family stacks; control sizes and line heights stay component-owned |
| `--pi-thinking`, `--pi-tool` | Thinking and tool activity tones |
| `--pi-syntax-comment`, `--pi-syntax-keyword`, `--pi-syntax-string`, `--pi-syntax-number`, `--pi-syntax-title`, `--pi-syntax-deletion` | Syntax-highlighting colours, independent of success/warning/error feedback |
| `--pi-chat-conversation-bg`, `--pi-chat-conversation-border` | Ordinary conversation surface and leading edge |
| `--pi-chat-user-bg`, `--pi-chat-user-border` | User-message surface and leading edge |
| `--pi-chat-system-bg` | System-message surface |
| `--pi-chat-activity-bg`, `--pi-chat-compacting-bg` | Session activity and compaction surfaces |

Define these on `:root`, alongside the base palette. Font properties accept font-family stacks, not complete `font` shorthands; keep `--pi-mono` monospaced for code alignment. The terminal's xterm grid and copy-selection overlay retain their configured font so cell geometry stays aligned. Existing themes may omit them: components fall back to base palette colours, existing colour mixes, and system fonts. Built-in themes declare them explicitly; most colours alias or mix base palette properties. Syntax deletions default to `--pi-danger`; the legacy `--pi-error` property remains a fallback for older external themes. Theme properties control appearance; direct CSS rules can also customise migrated base layouts. Components retain interaction and scroll controllers, while the base theme supplies default responsive CSS and visual accessibility treatments. These properties, like shared UI classes, remain experimental.

The example above is a partial palette. Use the [built-in palette files](https://github.com/jmfederico/pi-web/tree/main/pi-web-plugins/themes/assets) as a reference for the shared `--pi-*` vocabulary. `colorScheme` remains required metadata for native controls and browser appearance; declaring CSS alone does not set it. Theme pair `light` and `dark` values are local theme IDs from the same plugin. Auto mode follows the device preference within the pair; unpaired themes stay selected. See [theme selection and defaults](config.md#theme-default-and-device-choices) for device choices, fallback, and the preserved built-in IDs. Machine-bound remote theme contributions remain ignored; themes are app-wide.

### Read-only catalogs and scoped backends (v5)

Every v6 callback with a machine has `context.helpers.machine.catalog`. It lists and resolves registered projects, their workspaces, and saved sessions without requiring a plugin backend. Each catalog captures `machineId`; changing selection creates a new callback context, never retargets an existing catalog. Activation still provides plugin identity, template helpers, selection observation, and lifecycle signals—not a selection-bound catalog.

```ts
export default {
  apiVersion: 6,
  name: "Project dashboard",
  activate({ html }) {
    return {
      contributions: {
        applicationPanels: [{
          id: "dashboard",
          title: "Projects",
          render(context) {
            return html`<my-dashboard .catalog=${context.helpers.machine.catalog}
              .backend=${context.helpers.machine.backend}></my-dashboard>`;
          },
        }],
      },
    };
  },
};
```

Components and event handlers can call `catalog.projects.list()` / `get(projectId)`, `catalog.workspaces.list(projectId)` / `get({ projectId, workspaceId })`, and `catalog.sessions.list({ projectId, workspaceId })` / `get({ projectId, workspaceId, sessionId })`. Reads accept an optional abort signal. Session snapshots include public metadata, durable `pinned` state, and `runtime` (`not-hosted`, `idle`, or `busy`). Every snapshot includes `created`, `modified` (last session-file modification, used by native idle-age rules), and `archivedAt` (when the session entered the archive). Each is an ISO timestamp or `null` when unknown; `archivedAt` is also `null` for non-archived sessions. `pinned` is always a boolean. Discovery does not open a saved session or expose its transcript/private file path.

For selected or background workspaces, `catalog.sessions.list(target)` returns current and archived sessions. Pass `{ archived: false, signal }` as the second argument for current sessions only, or `{ archived: true, signal }` for the archive. The host still checks archive membership for current sessions. Listing one view does not require fetching the other in the browser.

Use `parentSessionId` to nest rows only when the parent is in the same workspace and returned list. `hasParent` can be true even if that parent is absent. Only `agentSubsession: true` identifies a verified tracked child. Never infer management from ancestry, names or copied history. Older providers can omit these fields; leave uncertain rows visible.

Session dates and pins let plugins implement age filters and lifecycle policies. Use `modified` for idle age and `archivedAt` for time in the archive—not the archive file's modification time. `pinned` reflects protection by any retained pin scope, matching core cleanup, not just the workspace being listed. Dates may be `null` for incomplete legacy records or hosted-only conversations. A null date means **unknown**, not an old date. Skip records whose required dates are unknown. Plugins using this metadata require an updated PI WEB host; there is no separate capability gate or fallback for older catalog responses. For example:

```ts
const rows = await context.helpers.machine.catalog.sessions.list({ projectId, workspaceId });
const cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;
const archiveCandidates = rows.filter((session) =>
  !session.archived && session.pinned === false && session.runtime !== "busy"
  && session.modified !== null && Date.parse(session.modified) < cutoff);
```

A plugin can show those candidates or counts using its own interface, then use the [session lifecycle service](#session-lifecycle). Re-read eligibility and pins before executing a cleanup policy: explicit lifecycle commands intentionally do not enforce pin protection. Core cleanup remains built in.

Paired plugins also receive `helpers.machine.backend` on their own machine. `backend.forScope({ kind: "machine" })`, `{ kind: "project", projectId }`, or `{ kind: "workspace", projectId, workspaceId }` returns the package's paired request, channel, or resource interface on that context's machine. Portable browser-only plugins have no paired backend. Existing workspace `peer` helpers remain available.

Server v5 peer callbacks receive `scope` instead of always requiring `project` and `workspace`. Machine scope carries no project; project scope contains host-resolved `project`; workspace scope contains host-resolved `project` and `workspace`. Browser/server package revisions, cancellation, and host authority checks still apply. Server v3 retains its workspace-only callback shape and cannot accept machine/project-scoped calls.

Workspace-scoped requests, resources, and channel opens read the daemon's last discovered workspace record. These lookups never start or wait for provider discovery. Startup and explicit workspace-list refreshes establish the record; workspace-change notifications request a background refresh. The previous record remains usable while refresh runs, then the replacement is published atomically. If no matching project record has been established, the lookup reports that discovery is not ready; refresh the project's workspace list. Unknown workspace IDs are rejected without triggering discovery.

Changes made outside PI WEB can remain unseen until the next discovery refresh; see [automatic Git worktree discovery](#automatic-git-worktree-discovery). Scope lookup establishes trusted identity, not a guarantee that a directory still exists. Plugin operations must validate the current facts they need; core workspace deletion retains fresh provider and safety checks and requests discovery again when its command settles.

Backend plugins declare `PI_WEB_HOST_CATALOG_CAPABILITY` in `requires`, then resolve it in `start({ capabilities })`. This provides the same read-only discovery locally to that daemon. Workspace providers must not depend on the catalog: it becomes available only after provider topology settles. The catalog remains read-only; use the separate [session lifecycle service](#session-lifecycle) for session mutations.

Machine-specific contributions are visible only on their owning machine; portable browser contributions follow selection. Switching machines does not stop backend work. Plugins must discard obsolete asynchronous UI results and clean up component-owned connections when their context changes.

A few design boundaries matter before implementation:

- Declare entries in `package.json` under `piWeb.plugins`; copy packaging from a standalone example. A package can contain multiple entries.
- Use only the public package entrypoints. Internal routes, services, and `dist/**` imports are not supported APIs.
- Keep browser assets in a narrow `browserRoot`: everything inside it is browser-public. Include the built dependencies and assets it needs, and keep secrets outside it. The installed plugin package is limited to 4,096 entries and 16 MiB, excluding `.git` and `node_modules`.
- Use host helpers for machine/workspace operations and module-relative URLs for plugin assets. Avoid hard-coded application paths.
- Rendering can happen repeatedly without a panel being mounted again. Own asynchronous state and use ordinary component lifecycle cleanup for connections, timers, and listeners.
- Keep workspace discovery separate from session-backed features, and keep agent behavior in a Pi companion rather than importing host internals.

## Session lifecycle

Plugins can manage a saved session by its full `{ projectId, workspaceId, sessionId }` identity, without selecting it in the browser or opening its runtime. The host resolves the workspace; plugins do not supply session file paths.

Browser v6 provides `context.helpers.machine.sessions` whenever the callback has a machine. Server plugins declare `PI_WEB_HOST_SESSION_LIFECYCLE_CAPABILITY` from `@jmfederico/pi-web/server-plugin-api` in `requires`, then resolve it in `start({ capabilities })`. Plugins that need runtime control instead declare and resolve `PI_WEB_HOST_SESSION_LIFECYCLE_V2_CAPABILITY`: v2 includes all v1 methods plus `abort` and `close`. Both exact versions remain available. The capability is local to that daemon and becomes available after workspace providers have settled; workspace providers must not depend on it.

| Method | Effect |
| --- | --- |
| `get(target)` | Read `{ sessionId, pinned, archived }`. |
| `pin(target)` | Persist a pin in the target workspace for an active or archived session. |
| `unpin(target)` | Remove that workspace's pin; pins in other scopes remain in effect. |
| `archive(target)` | Archive that session, without implicitly archiving descendants. |
| `restore(target)` | Restore an archived session without starting its runtime. |
| `delete(target)` | Permanently delete an already-archived session. |
| `abort(target)` | Interrupt current work and clear queued prompts, leaving the runtime open. Server capability v2; optional on the browser helper. |
| `close(target)` | Stop work and unload the runtime, preserving any saved conversation. Server capability v2; optional on the browser helper. |

```ts
// In a browser plugin's event handler, using IDs returned by context.helpers.machine.catalog:
const sessions = context.helpers.machine?.sessions;
if (!sessions) throw new Error("A machine is required");
const target = { projectId, workspaceId, sessionId };
await sessions.pin(target);
const state = await sessions.get(target);
```

**Pins protect cleanup, not explicit plugin commands.** A plugin can explicitly archive a pinned session or delete it once archived; it does not need to unpin first. Native busy-session and archived-only deletion safeguards still apply. Plugins are trusted code and must decide when to request confirmation for destructive actions. Cleanup previews remain estimates: cleanup rechecks eligibility and pins when it runs, rather than freezing a session list.

Calls accept an optional `{ signal }`. Cancellation or plugin disposal prevents new work; it does not undo a mutation already admitted by the host. Call mutations from event handlers or background work, not render or availability callbacks. Errors are reported to the caller; do not automatically retry a destructive operation after an ambiguous transport failure without checking the current state.

### Interrupting current work

Use the existing `catalog.sessions.list({ projectId, workspaceId })` to discover sessions and their `runtime` status (`not-hosted`, `idle`, or `busy`). Pass a selected session's full identity to `abort`; no separate listing or browser selection is needed.

```ts
// In a browser plugin's event handler:
const sessions = context.helpers.machine?.sessions;
if (!sessions) throw new Error("A machine is required");
await sessions.abort({ projectId, workspaceId, sessionId });
```

The v5 browser helper keeps its v1 shape and exposes `abort` and `close` as optional methods for compatibility. Check each method before use on v5. Both are required on v6 machine helpers. If a request fails, report the error rather than falling back to another lifecycle operation.

Aborting preserves the conversation and uses the same interruption behavior as the native Stop action. It targets current work only: it does not open a saved session, cancel pending startup, stop descendants, or persistently pause the session. Valid sessions without a hosted runtime are a no-op; missing or mismatched identities reject. Later messages and child lifecycle notices can start another run, including reopening a parent. A loop over sessions is therefore not a guaranteed bulk pause. Interrupted tools may have partial effects; abort does not roll those effects back.

### Closing a runtime

Use `close(target)` to discard a newly created, unused session that exists only in memory. It stops current work, clears queued prompts, and disposes the runtime; a hosted-only session then disappears from the catalog. If a transcript was already persisted, the saved conversation remains discoverable and can be reopened. Closing is therefore not a substitute for archiving or permanently deleting saved sessions.

```ts
// Discard a session created for a workflow that was cancelled before use:
const sessions = context.helpers.machine?.sessions;
if (!sessions) throw new Error("A machine is required");
await sessions.close({ projectId, workspaceId, sessionId });
```

Closing one session does not close its descendants or prevent later reopening. A child runtime's teardown suppresses its own new completion notice, but already-pending notices and other messages can still reopen a parent. Calls validate current catalog membership: after discarding a hosted-only session, another call with its now-missing identity rejects. Closing a saved session without a runtime does not open it.

### Pin-storage upgrade

Session pins are daemon-owned managed state in `$PI_WEB_DATA_DIR/session-pins.json`. The updated daemon imports existing pin scopes, ordering, revisions, and cleared scopes from `navigation-preferences.json` once. Project and workspace ordering stays web/API-owned in the original file. Browser pin actions, plugin commands, and cleanup then use the same daemon-owned pins.

Upgrade/restart the web/API process **before** starting the updated session daemon, then reload the browser. Do not keep an older web/API process writing pins after the daemon takes ownership. New web/API processes do not fall back to legacy pin writes if the daemon is unavailable or outdated. **Restarting sessiond interrupts active sessions and terminals**; schedule this cutover when they can be interrupted.

## Trust and recovery

**Install only trusted plugins.** Browser entries run in your page. Server entries run inside the session daemon with its filesystem, environment, and process permissions. They are not sandboxed; blocking or faulty server code can affect every session on that daemon. Timeouts help with cooperative work but cannot stop blocking code.

If a plugin is missing or fails, first check **Settings → Packages** on the affected machine. Confirm it is installed, enabled, compatible, and active. Check the browser console for browser failures and `pi-web logs` on the target for server failures. A restart-required or stale state usually needs a session-daemon restart followed by a browser reload.

If the required Terminal browser plugin fails to load or start, sidebar navigation for projects, workspaces, and sessions is unavailable on the affected machine. Unlike the former built-in sidebar, the bundled Standard Sidebar follows the same startup checks as other plugins. Settings and the machine switcher remain available. After fixing the Terminal failure, reload the browser.

When the UI cannot recover, run these commands on the affected machine:

```sh
pi-web plugins disable <plugin-id> --restart
pi-web plugins safe-start show
pi-web plugins safe-start set bundled-only --restart
pi-web plugins safe-start set none --restart
pi-web plugins safe-start clear --restart
```

- **Disable** keeps a named optional plugin from loading on the next daemon start.
- **Bundled-only** excludes external server plugins while retaining bundled tools.
- **None** imports no server plugins. Diagnosis and project-folder workspaces remain available, but Terminal and terminal-backed workflows do not.
- **Clear** restores ordinary startup after you repair or remove the problem package.

Safe start remains set until cleared. `--restart` restarts only when PI WEB recognizes a safe installed-service action; otherwise it prints manual instructions. These commands edit configuration without loading plugin code. Use `--config /path/to/config.json` for a non-default configuration, and inspect active work before any restart.

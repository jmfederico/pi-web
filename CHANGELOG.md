# @jmfederico/pi-web

## 1.202612.6

### Patch Changes

- f1e3901: Browse Relay packet files in the read-only **Relays (beta)** workspace panel, with the newest packets first. Open an active Relay directly from its session row. Use `/relay-worktree` to review a charter and its destination before starting the Relay in a new Git worktree. All later legs stay in that new conversation.
- df14be4: Show CLI help without running service commands, and reject unexpected arguments before they can trigger a service action.
- 54d8555: Find installed and available packages in one searchable list, with readable names, update actions and inline PI WEB plugin switches. Rows stay in place while you install or remove packages.
- b1f35db: Update bundled code highlighting to highlight.js 11.13.0.
- b1f35db: Update Markdown rendering to marked 18.4.2.

## 1.202612.5

### Patch Changes

- 4ff4043: Run Jump to top and Jump to end from the Actions palette, or assign keyboard shortcuts to them in Settings.
- afa37cf: Browser plugins can add model-specific controls beside the model and reasoning controls in the composer. In narrow panes, the model button stacks the provider above the model name to leave room for nearby actions.
- 3e87797: Add opt-in idle runtime eviction to reclaim memory and stop session-owned MCP processes without archiving conversations. Saved sessions reopen on demand.
- 7c4058d: Check for Pi package updates on demand from Packages & plugins. Confirmed updates appear next to the affected packages, and manual updates remain available under Manage package.
- 56c1b54: Open sessions with transcripts too large to read as a single string, including after a session daemon restart.
- 868127b: Expose the last observed agent progress time in the session status API so clients can see how long a running session has been quiet.
- 4ff4043: Pin or unpin the selected session from the Actions palette, or assign one keyboard shortcut to do both.
- fbf8a14: Show the full Codemode script above its result when you open the tool call’s details in chat.
- 7326140: Add an optional single-session Relay beta in Settings → Packages & plugins. Review the charter and select **Approve and start** without typing the packet name. Each leg starts with a fresh context in the same conversation, using the saved charter and baton. Chat marks each new leg and shows when the Relay finishes or needs help.
- 113119a: Prevent xterm cursor and keypad controls from leaving stray digits and symbols in tool output.
- 93e6a8e: Find settings by what you want to change, and see whether each change applies to the selected machine, the UI server, or this browser. Use one theme picker for both your browser choice and the server default. Rename a PI WEB installation from its machine’s Details, separately from its local display name. Dropdowns look like editable controls. Config files, active values, and saved defaults are shown as labeled, read-only details.
- 7c4058d: Manage Pi packages and PI WEB plugins from one Settings page. See which plugins a package provides, change plugin settings, and check runtime status alongside package actions.
- 3eca26b: Update the HTTP server to Fastify 5.12.9.
- 9efafd2: Update response compression to `@fastify/compress` 9.4.2.
- 660a972: Update WebSocket support to `@fastify/websocket` 11.3.8.
- 97ab8c5: Update marked to 18.4.1, including its fixes for HTML blocks, emphasis near tildes, and some autolinks.
- 660a972: Update the bundled Mermaid diagram renderer to 12.4.1.
- 58dee42: Update server schema validation to TypeBox 1.4.9, and the message editor to CodeMirror view 6.44.3.
- 660a972: Update the HTTP client to undici 8.14.1.
- 29abd91: Update ws to 8.23.2, fixing remote denial-of-service vulnerabilities GHSA-rx28-c24h-x234 and GHSA-w7p6-25gg-jppr.

## 1.202612.4

### Patch Changes

- 7792c5f: Make the Archive with descendants shortcut archive the selected session even when there are no unarchived descendants. Archiving descendants still requires confirmation.
- 4954dcf: Assign shortcuts to copy the selected session ID, session link, workspace ID, or workspace path. Copy a saved or archived session’s link from its row menu as well.
- a3d3ef2: Press Escape to leave the chat input, then W to see navigation shortcuts. Use W S for sessions, W T for tabs, or W ? to change the leader key. The action palette keeps ⌘K on Mac and Ctrl+K elsewhere. Holding the final key of a shortcut that focuses chat no longer types it into the draft. These defaults leave browser settings and browser tab shortcuts available. In Keyboard shortcuts, you can hide the badges on controls or the shortcut panel independently.
- 5481eb7: Truncate oversized plugin backend channel payloads (close reasons and error messages) in linear time instead of quadratic. The truncated output is byte-identical; only over-limit inputs are affected, and normal-sized payloads are unchanged.
- 5e2a030: Add Restore archived session and Archive with descendants to the Actions palette. Both can be assigned keyboard shortcuts in Settings.
- 15f4a88: Support Pi 1.10.0.
- edde108: Support Pi 1.9.1. Update the server TypeBox release and the Material file-icon theme.
- 8da0fa7: Support Pi 1.9. Update the locked undici release used for HTTP.

## 1.202612.3

### Patch Changes

- 8dbf825: Register built-in Pi extensions in Pi's order (`codemode`, `tool-search`, `mcp`) so connected MCP servers are not listed twice in the system prompt when running with Pi 1.9+.
- b7488bb: Show question context as a separate Markdown block above the questions and keep it visible after you answer. Align the Questions and Answers cards, and keep the original options available to reopen.
- 5a50b62: On macOS, the session daemon can recognize a reused PID after reboot when both the recorded and current process start times are available and differ. If either start time is unavailable, it still checks whether the PID is alive.
- e9bfa8a: Update compatible releases of locked runtime libraries for WebSockets, content negotiation, JSON responses, directory matching, and source-map generation.
- 1523e45: Reload the browser to pick up plugin UI rebuilds without restarting the session daemon. Locally installed plugin UIs can use the running backend while a backend update is pending. Distributed packages keep the last matching UI if it is still cached.
- 8b82f8c: Sort workspace sessions by recorded activity instead of file modification time when possible, so copying files or appending usage records no longer bumps sessions to the top.

## 1.202612.2

### Patch Changes

- 0435447: Show proposals in agent question forms. `ask_user` accepts optional Markdown context that the form renders above its questions, and the scheduled-tasks skill puts the proposed task there. Claude models often drafted proposals only in hidden thinking before asking for approval, so the user never saw what they were approving.
- 84af9d8: Keep a code block's height while a Mermaid diagram replaces highlighted source, so the chat transcript does not jump. Asynchronous content renderers can hold that height until their settled size is ready.
- 5a0fc21: Update the supported Pi line to 1.8. If you have Claude Sonnet 4.5 selected as a default or enabled model, choose a model available in Pi 1.8; Pi no longer includes that model in its built-in Anthropic catalog.
- 74aada8: Fix workspace tool tabs so a trackpad can scroll them horizontally in Chrome. Reaching the last tab no longer leaves the row stuck, bouncing in place.

## 1.202612.1

### Patch Changes

- 40d273d: Let the session daemon finish cleaning up when it receives a shutdown signal, even when a Pi dependency also handles that signal.

## 1.202612.0

### Patch Changes

- 018141e: Open bare `file://` references from chat in Files, including workspace-relative references like `file://./reports/report.pdf`. The default session prompt now explains which file references users can open and download.
- b387437: Open message details and actions with one click on the three dots. Model and time appear beside the actions when space allows, without moving the trigger.
- 272a1f3: Install PI WEB with the runtime dependencies tested for the release, using your existing Pi. Locked updates keep the previous release available for rollback and leave service restarts up to you. Global npm installs remain supported.
- 658771d: Verify the locked install's runtime dependency versions against a five-day npm publication cooldown, with documented exceptions for urgent security fixes. Standard global npm installs keep normal npm dependency resolution.
- 3a60251: Enable Private input by default. PI WEB installs the package once per agent profile at session-daemon startup. Explicit plugin disables and removals after provisioning are respected. Users still review the destination and choose whether to save each secret.
- 2e83664: Update Markdown rendering to Marked 18.4 and image dimension detection to image-size 2.3. Update the workspace-provider plugin example to build with TypeScript 7.
- 67afabc: Allow separate PI WEB instances on the same host to share a session archive without sharing the rest of their data directories.
- ae62d90: Let browser plugins move or rename workspace directories without copying the tree. An existing empty destination directory may be replaced.
- 548ec4f: Keep plugin file writes and moves inside the workspace. Writing through a missing or outside symlink is now refused, folders are no longer created outside the workspace before a path is rejected, and moving a symlink renames the link instead of its target.
- 73e77b8: Allow workspace entries with names such as `..cache` without allowing parent-directory traversal.

## 1.202611.7

### Patch Changes

- Create a Git worktree from **Workspaces +** without starting an agent, or ask an agent to create it in a new conversation without leaving the current one. The manual form suggests a branch and folder from the worktree name. Set the default folder for the machine or override it in **Project settings**, where you can also change the project's display name without moving it. Remote projects need the updated session daemon.

  Removing a workspace now keeps your current tab open. Choose **View output** from the workspace menu to follow the removal or see why it failed.
- Rename sessions from the session menu or with `/name`, without changing their transcripts or links. Remote sessions need the updated session daemon.

  The composer reuses recent slash-command results and makes fewer file-suggestion requests while you type `@` references. On iPhone and iPad, long-press anywhere in the empty composer to open the native edit menu.

  Transcript pages now respect the requested message limit, even when a single turn is longer than the page. Requests without a limit use the default page size.
- See each scheduled task's project, workspace, latest outcome, and next run in one place. Filter to the current project or workspace, expand report previews, or open the run's conversation directly. Filter run history by project, workspace, date, or outcome. The dashboard keeps your selected task, history filters, and page when you reload or use Back and Forward.
- The Files explorer lists large directories faster by skipping file size and modification time, which it does not display. The Git panel stops polling in hidden tabs and refreshes when visible again. Collapsed sidebars stay closed when you click or drag their edge; use the chevron to reopen them.
- Update the supported Pi line to 1.7. On global npm and Pi-package installs, the Updates panel can run `pi update` in the maintenance terminal when the loaded Pi is too old. Restart PI WEB separately afterward. `pi-web doctor` also recommends the command.

  Fix browser terminals failing to connect on Bun 1.4.5. Update the bundled Mermaid renderer to 12.4, along with editor and web server dependencies.
- Browser plugins can delete empty workspace directories or explicitly request recursive deletion. They can also request `WorkspaceFileRequestOptions.metadata: "none"` for faster directory listings without size or modification time; the default is unchanged. Plugins can dismiss their own completed workspace terminal runs, removing the run from Terminal history and closing its associated terminal. The bundled workspace-provider example now uses the same Node.js type definitions as PI WEB.

  `PiWebStatusResponse.commands.updatePi` exposes the Pi self-update command when available. Use `PiWebStatusResponse.commands` for maintenance actions; the deprecated `PiWebStatusMessage.command` field is no longer populated.

## 1.202611.6

### Patch Changes

- 92021bd: Make session archival safer. Archival never deletes an original that changed after it was copied, and reports when an original is kept. Retrying an archive whose original was left behind finishes cleanup or reports a conflict instead of reporting success, and restoring it keeps the newer original. Session IDs must be unique: archival stops and names the files when it finds more than one transcript for an ID. Archival also includes running tracked subsessions even when their spawn link was not saved, and declines a tree selection made stale by detaching a child.
- 0eecff3: Ship the licenses of third-party packages bundled into the web client and browser plugins, including the source location and copyright notices for the ELK layout engine in Mermaid diagrams.
- fffd071: Load the main web client's Markdown, stylesheet, and localization libraries from installed packages instead of shipping another copy in the client bundle. Production installs no longer need a separate copy of the bundled CodeMirror editor.
- f8fc130: Update the CodeMirror editor view used by the message box and Files viewer to 6.44.
- dbea5c5: Keep relay names aligned in the Relays tab by using the same dropdown for one or more relays.
- 72c897a: Update runtime dependencies and verify the Pi integration against SDK 1.6.1. With Pi 1.6.1, the sign-in dialog no longer labels a saved key that cannot be used as configured.
- 71de860: Focus the message box of a newly started session reliably, including in the installed app.
- 8fb7b9a: Stop iPadOS and iOS 26 from blurring the top of PI WEB just below the status bar or Safari toolbar. An invisible full-width strip at the top edge gives Safari the app background colour to use, so the system blur stays off. The strip does not draw anything or block taps.
- dfd1a4a: Keep the iPad keyboard Shortcuts bar from covering the composer and status bar or moving the page. The first time the bar appears, PI WEB reserves its height at the bottom of the app and keeps that space on that iPad, including after reloads. The strip says what it is for and has a Remove button that frees the space until the bar appears again. While the bar is up, trackpad scrolling and touch drags that no panel can scroll no longer slide the whole page. Detection uses a small, stable viewport reduction while a text field is focused; other devices and the full software keyboard keep their existing behavior.
- 41e70a3: Serve Material file icons from the locally installed theme package instead of shipping a second copy of the artwork. No CDN connection is needed.
- b333874: Update the bundled Mermaid diagram renderer to 12.3.
- 1169567: Disable routine HTTP access logs by default in web and sessiond while keeping application diagnostics. Set `httpAccessLog` to enable structured completion records, and use `logLevel` to set the minimum severity. The gateway returns an `x-request-id` that also identifies requests to its local daemon.
- 52964f9: Warn when Pi is older than the version this PI WEB release supports. The Updates panel and `pi-web doctor` recommend updating Pi and restarting PI WEB; older Pi versions still run.
- 93a880d: Keep PI WEB responsive while a large session daemon runs Git and other plugin commands. Commands now start from a small helper process, so selecting a project no longer pauses every other request for one to three seconds when the daemon holds many long sessions.
- dca6646: Avoid installing extra copies of the terminal emulator and syntax highlighter. Their portable plugins still include the browser code they need.
- 5995d89: Keep the portable Relays viewer’s Markdown parser in sync with the version used by PI WEB.
- c2eb396: Show how many tasks need attention on the Scheduled tasks tab, without opening the dashboard.
- dafb3ba: Reduce the Scheduled Tasks package size by using the installed cron parser and Pi's TypeBox instead of bundling extra copies.
- 65fb1de: Scroll the desktop workspace navigation menu button with the tool tabs, keeping only the panel toggle fixed at the edge.
- e7327ec: Attribute server plugin logs to the plugin that emitted them, even when its log details include a different plugin ID.
- deaa7eb: Fix automatic session naming with OpenCode Go models. Naming requests now send the session id that OpenCode requires, instead of failing with `400 MissingSessionID` and falling back to the first request text.
- a3af7c1: Render Mermaid diagrams through one shared engine and show them as static images, instead of loading a separate copy of the engine for every diagram. Many diagrams now render faster and use much less memory.
- c887984: Keep the chat send shortcut unchanged when resizing the window. Enter now sends by default even in a narrow desktop window; touch devices with a coarse primary pointer still use Enter for a new line.
- 3f8bff8: Keep rendered previews, such as Mermaid diagrams, in place when they scroll out of view. Previously they reverted to source offscreen and re-rendered on return, changing their height and making the chat jump.
- 056ed27: Emit a single `web.ready` info log with the bound address and port when web/API stdout is not a terminal. Interactive terminals keep the startup banner and URLs.
- 7d26a86: Use themed buttons in the Create worktree dialog and highlight the primary action.
- a06b30d: Keep apostrophes, quotes and trailing backslashes intact in Create Worktree requests. The shortcut now requires Pi 1.5.1 or later.

## 1.202611.5

### Patch Changes

- db971e5: Allow agents to message sessions across all projects on the same machine with the global `crossProjectSessionMessages` setting or `PI_WEB_CROSS_PROJECT_SESSION_MESSAGES` environment override. It defaults to off, still requires session messaging to be enabled, and takes effect after restarting the session daemon.

  Keep archived transcripts read-only when archival races with session-message delivery.
- 97dfd40: Fix MCP sign-in when an iPad copies the loopback callback URL without its `http://` prefix. Restore the current callback's scheme before submitting the pasted URL, while preserving OAuth validation.
- 6a733bf: Reorder tabs from the Navigation menu using drag handles or arrow controls. Remember the order in this browser, including when tabs are hidden and shown again. Use Reset order to restore the default arrangement without changing tab visibility. Show a notice if browser storage cannot save the preferences.

## 1.202611.4

### Patch Changes

- d9f8ee0: Reduce slowdowns from long running chats by reusing usage statistics instead of recalculating them on every streamed update. Running state, queues, and questions still update promptly; token totals, cost, and context usage refresh on the next two-second heartbeat when their inputs change.
- 7a8610d: Strip terminal colour and formatting codes from tool results and errors in the conversation view.
- 6f219d1: Require clear archival wording in the agent's self-archival instructions. Archive tracked subsessions together with their parent, preserving transcripts and reporting busy descendants instead of stopping their work. Keep independent sessions and forks unchanged, and preserve new transcript content when retrying a failed archive batch. Reject conflicting archive destinations without overwriting transcripts or deleting active files.
- 8716565: Refresh the bundled PI WEB preview banner with the current logo, colors, and uppercase name.
- b97c0fa: Fix large photo attachments failing with “Maximum call stack size exceeded” during image validation.
- 3dfdbb6: Make Restart target the selected machine and share restart handling across the action menu, Updates, and Settings. Updates and Settings now offer direct, service-specific restart buttons with machine and interruption warnings; the generic Restart action keeps its confirmation dialog. Wait for the target machine's Terminal plugin before launching, and keep the gateway web restart shortcut available across Settings visits because active host and port settings cannot be confirmed. Show pending feedback in Updates only while preparing and launching the terminal command, not while services restart. Add a machine-scoped restart capability for browser v5 plugins with explicit cancelled or launched outcomes.
- 168f8be: Let plugins interrupt current session work or close its runtime to discard an unused, memory-only session. Closing preserves any saved conversation. Server plugins can require session-lifecycle v2; browser plugins can use the optional sessions.abort and sessions.close helpers. Existing lifecycle and catalog APIs remain supported. Neither operation persistently pauses sessions or stops descendants.
- 1e4427f: Add an optional Private input package for saving a user-entered secret to a new file without including the value in the conversation. Include its installation, recovery, and privacy guide in the published package. Confirm outcome notifications from session history so a failed delivery can be retried without saving the secret again.
- 58be8e7: Keep private-input forms outside collapsed activity with a reusable standalone placement option for plugin tool renderers. Add native password and multiline entry modes with Show/Hide controls, warn before visible multiline entry on browsers without masking, and prevent format switches from discarding line breaks. Simplify capture to the request, destination, secret field and Save/Cancel actions, with optional multiline entry and recovery controls only when needed. Saving confirms the displayed destination without a separate checkbox; existing files are never replaced. Keep secret fields at least 16px to avoid mobile focus zoom.
- a37be0e: Reject dangling destination symlinks when saving private input on Windows instead of creating their targets. Windows capture now requires a filesystem that supports hard links; existing files and symlinks remain untouched.
- b1c46c0: Automatically dismiss settled extension dialog cards after a ten-second countdown. Choosing Keep visible or revealing an answer cancels dismissal so the card stays available while reading.
- 3149747: Let transcript renderers use their own paired plugin backend on the conversation's machine, with requests and channels cancelled when the rendered view is retired.
- 7b3b571: Keep working indicators visible inside intervention circles on machines, projects, and workspaces, including when unread activity is also present.

## 1.202611.3

### Patch Changes

- c93273e: Simplify MCP setup with one copyable agent instruction containing available configuration paths, a documentation link, and a clear placeholder for the server to configure.
- 0c6e7f2: Apply environment-enforced MCP enablement to trusted project-defined servers as well as global definitions, while preserving project trust checks and enforced server definitions.
- adb0e09: Add a removable MCP manager package. Its thin Pi extension loads configured servers in both the TUI and PI WEB; its web plugin provides Global, Project, and Session controls, setup guidance, and clear save feedback. Session choices survive resume and are copied to forks and agent-created sessions. Pi retains connection, authentication, and native `mcp.json` ownership.

  Add capability-based APIs for private, inheritable session state and read-only project trust, so plugins can integrate with sessions without feature-specific core routes.
- fb35fe8: Drag projects, workspaces, and pinned session trees to reorder them in the sidebar. Insertion feedback, edge scrolling, and press-and-hold dragging on touch screens complement the existing Move up and Move down menus. All paths share the saved order across devices. Prevent text selection from competing with row dragging on Safari, and add a copyable project path to the project menu. Unify project, workspace, session, and machine menus into actions, options, and details groups. Keep Copy ID last in Details without displaying the ID value, keep menus open after copying, and label the project action Close project.
- 9271b42: Provision shipped automatic Pi packages once per agent profile so removals through `pi remove` or manual package-settings edits persist across daemon restarts. Preserve existing Settings dismissals, retry failed initial installs, and keep configured copies aligned with the running PI WEB version without changing resource filters. Explicit reinstall remains available. Older CLI or manual removals without a provisioning record may receive one final automatic reinstall during rollout.
- 51bd733: Clarify PI WEB's positioning as a remote-first runtime for AI coding agents, with a web interface for managing their work.
- 1f2d1ca: Restore sessions into the existing newest-modified-first order instead of leaving them at the bottom of the session list.
- 7cf9a20: Clarify the Swedish retry label when checking whether a project is trusted.

## 1.202611.2

### Patch Changes

- 3660d97: Keep question actions visible at the bottom of the conversation instead of showing competing chat and answer send buttons. Switch to chat without discarding draft answers, and return to answering by editing an answer or choosing Answer questions.
- 74c97de: Fix JSON file uploads failing by sending files as raw bytes instead of parsing them as API requests.
- f0d5f9b: Allow changing trust from each project's menu, including projects without Git. Clearly scope the setting to the root folder; other worktrees keep their own trust settings.
- 91a7a38: Allow dragging image previews in both directions after pinch zoom without switching gallery images. Preserve browser zoom and gallery swipes at normal zoom.

## 1.202611.1

### Patch Changes

- 5a8181c: Add one `hostAccess` policy for production and development: restrict access to local addresses and listed hostnames, or explicitly allow any hostname. Configure it in General settings or with `PI_WEB_HOST_ACCESS`. A persistent notice prompts new and existing installations to choose; until then, production hostname restrictions remain off and development retains its legacy `allowedHosts` behavior. Allowing any hostname or leaving the decision unresolved lacks application-level DNS-rebinding protection.

  Reject malformed Host headers and cross-origin browser mutations and WebSocket upgrades regardless of hostname policy. These checks do not replace authentication or restricted backend access.

  **Upgrade guidance:** Reverse proxies must preserve public Host (including nonstandard ports) and browser Origin unchanged. Restart web/API and the development UI server, if running, after changing the policy; no session-daemon restart is needed for this change. See [browser request security](https://pi-web.dev/config#browser-request-security) for configuration, proxy requirements, and restart details.
- 3806bbd: Keep a session's **Needs input** state and its open question form in step. Both now close when the conversation continues, including a message sent before the question that is delivered after it. Passive entries, such as extension notices or shell output, leave both open.
- 569f070: Clarify agent guidance to separate user actions from questions and approvals, and keep intervention requests short with detailed instructions in chat.
- 028ec93: Ask for confirmation before saving or resetting a hostname policy in Settings that would block the current browser hostname after restart. Cancel preserves the draft; Save anyway keeps the requested policy unchanged.
- b1e4ca0: Make automatic model availability explicit in the model picker's All models view, keeping the Enabled view focused on choosing a model. Enabling all current and future models clears the saved manual selection and disables individual availability controls. Turning it off starts a new manual selection containing every currently available model; newly discovered models stay disabled. Catalog refreshes preserve the saved manual selection, even when it includes every current model, instead of silently enabling newly discovered models.
- 5edf6bf: Style the Allowed hostnames select as a form field, consistent with the other settings inputs.
- d6d1159: Keep a federated machine's language pack on that machine. Its translations no longer change the interface language while another machine is selected. Gateway language packs still apply on every machine.
- 4460f0c: Support Pi installed with the managed installer (`pi.dev/install.sh`). PI WEB now finds that Pi's SDK from the `pi` command on `PATH`. Services installed with `/pi-web install` from a managed Pi keep working after `pi update`, because they follow the install's current version instead of one release. Installation preflight verifies any explicit Pi selection retained for services and reports specific failures before changing configuration or services. Services installed earlier from a managed Pi need `/pi-web install` again.
- 52bc7ad: Give system messages a consistent, readable chat presentation. Show sender attribution once for new session messages using structured sender and body information, while preserving existing messages and agent-facing history.
- Update HTTP, static-file, and URI parsing dependencies to address reported security vulnerabilities without changing the supported Node.js requirement.
- Keep bundled Relay and scheduled task tools compatible with Pi 1.5 by using Pi-provided TypeBox schema imports.
- a756302: Combine browser errors, server notices, and session notifications in one pinned notification area, including when no session is selected. Keep the header compact with severity icons and counts in both expanded and collapsed states, with full labels for screen readers. Show notification sources, preserve each item's dismissal and retry behavior, and reopen collapsed notifications for new errors without moving keyboard focus. Persistent session conditions remain in the Notices tab. Keep short notification messages visible on small screens instead of letting the transcript squeeze the list out of view.
- 31539bd: Acknowledge question answers and skips without waiting for the agent to finish working, preventing misleading remote-machine timeout errors during long runs.
- c95aef4: Add a Restart action that confirms the selected services and runs the existing restart command in the gateway's maintenance terminal. Show a simple activity warning for daemon restarts, and link hostname-policy notices to web restart confirmation. Only offer per-service restarts when a targeted command is available; never substitute a full restart.
- 5f3c99e: Open a session from a link that contains only its ID, such as `?session=${PI_SESSION_ID}`. PI WEB finds the machine, project, and workspace that list the session and redirects to its full link.
- 74e4d5a: Add `archive_self` so agents can end their run and request archival of their own session once idle, preserving its transcript. New conversation work cancels the request. Archival conditions stay in user instructions, including for scheduled tasks; the scheduler does not infer when to archive.
- 5fb2259: Let plugins extend Markdown syntax across chat and Files previews, with host-owned sanitization and rendering that supports streaming. Add a shared Markdown rendering capability for plugin views.
- fb81d25: Keep assistant message menus in the same corner layout inside event groups and ordinary replies, without an empty menu-only row. Show expanded message metadata below its content.
- e42938f: Limit community plugin listings to packages with the project-specific `pi-web.dev-plugin` npm keyword. Plugin authors must include this keyword to appear in listings; the broader `pi-web-plugin` tag is no longer used for discovery.
- 2d18142: Fix Sign in with ChatGPT from the web UI by supplying Pi's persistent installation device ID during OAuth login.
- a21b7e6: Keep chat streaming when switching projects or workspaces, and let Refresh messages restore an abandoned session connection without reloading the page.
- b000bbb: Let themes contribute loading-screen colours that appear before JavaScript runs, following the gateway's delivered default theme rather than a browser-local theme preference. Replace the pulsing logo glow with a small sweeping activity line, respecting reduced-motion preferences. Keep the development logo and activity line purple when themes contribute colours.
- 7b4cff9: Allow subsession lifecycle notices to wake an idle parent after Stop or an earlier error. Retry notices missing from the conversation up to three times with backoff, without replaying notices already inserted or retrying agent failures. Show delivery errors when retries are exhausted and retain unread notices for later recovery.
- 3aa6cdb: Keep the session activity indicator on "running tool" while a tool streams output, rather than showing an internal event name. Preserve the current activity when entries are added during a turn.

## 1.202611.0

### Patch Changes

- 8646931: Include request-correlated transport errors in session daemon logs so oversized channel rejections can be distinguished from unrelated disconnects.
- 84a3287: Add actions to copy session, workspace, project, and machine IDs from their menus without displaying the IDs.
- 0ec82b5: Add plugin renderers for transcript tools and displayed custom messages, with tool resolver chaining for delegation, replacement, and wrapping. Custom messages use the first matching renderer. Keep the existing view as fallback and provide a default-view control.
- 5b0f00b: Show a static “Needs input” indicator when a session needs the user's attention to a request, including plain-text questions, structured forms, and extension dialogs. Clear agent-requested intervention when any new run starts, and retain it across restarts. Show the agent's request in the transcript as an “Input requested” card instead of inside collapsed tool activity.
- d982b52: Automatically restore missing macOS terminal helper execute permissions during terminal checks and creation, preventing failures after reinstalling or updating.
- ad06af3: Move automatic session naming into a removable bundled Pi package, usable in both PI WEB and the TUI. Remove the package to use another naming extension. Migrate naming tuning into package-owned configuration and remove the old writable core key. Core configuration APIs reject the retired setting. Migration failures log errors, retain source data, and allow startup to continue. Update the web UI when extensions rename sessions.
- 6e82a8d: Keep plain-text code blocks and files in raw view without unnecessary Highlighted/Raw controls.
- f91fcb4: Keep routine workspace plugin requests, including terminal badge updates, from repeatedly launching Git discovery and stalling the session daemon. Refresh workspace records through discovery and change notifications while retaining fresh validation before workspace deletion.
- 7ebaf86: Keep the reading position steady when scrolling upward into long code blocks that finish rendering as they enter view.
- 4ac2158: Coordinate chat scrolling through one viewport owner so consecutive history prepends preserve the original reading position and queued scrolling respects user navigation. Keep saved positions and disclosure choices separate between machines, while preserving existing local state.

## 1.202610.9

### Patch Changes

- a2d4c60: Move Dismiss into closed extension-dialog headers and hide text-input answers by default, with an eye icon to reveal or hide them.
- 33f6a57: Show machine names without URLs consistently in PWA and browser headers, and keep the machine logo visible in the mobile machine picker. URLs remain available in tooltips and machine details.
- 0dc78b3: Require confirmation of scheduled task definitions before creation or updates, and keep task prompts faithful to the user's request without adding execution plans or unrequested files.
- 447d64b: Add an agent action to permanently delete archived scheduled tasks and all their definition and execution history, while preserving existing conversations.
- 7fb972c: Add an optional, disabled-by-default scheduled agent tasks package (beta) with conversation-based task management, a persistent execution ledger, background conversation dispatch, and a read-only dashboard with execution history, conversation links, and collapsed disclosures for current task prompts and saved run instructions.
- 63a7360: Redesign the scheduled tasks dashboard around problems needing attention, reported results, and upcoming work. Keep list rows focused on linked titles, status, and time. Open task history and technical details only when needed, with full reports collapsed by default and warnings and text links to conversations inside task details.
- 4473955: Summarize cleanup rules and protections in a compact icon-led list, with a warning when pinned sessions are included. Clarify that preview counts are estimates and eligible sessions are rechecked when cleanup runs.
- 14c0848: Keep autocomplete suggestions anchored above the editor when the iOS keyboard is open.
- 68b1c83: Open the native attachment chooser directly on non-Android and unknown devices, including iPhone, iPad, and touch-enabled Windows machines. Keep Photos, Camera, and Files shortcuts on Android so its photo gallery remains accessible.
- 2f3f7fa: Add locally bundled Material file-type shapes to Files and Git in a single muted tone that follows the active colour theme. Select file icon themes independently of colour themes in Settings, and let plugins contribute additional icon sets. Git preserves status labels and uses filename colours to distinguish changes without tinting the icons.
- ec64552: Expose session pin, unpin, archive, restore, and archived-session deletion to browser and server plugins using explicit session identities. Pins protect cleanup without blocking deliberate plugin commands. Expose creation, modification, archive timestamps, and pin state through session discovery so plugins can implement their own age filters and cleanup policies without a cleanup-specific API. These metadata fields are always present; unknown dates are explicitly `null`.

  Use the same native lifecycle guards for core cleanup and explicit plugin archive/delete commands.

  Move session pins to daemon-owned storage, preserving existing pins. Upgrade/restart the web/API process before restarting the session daemon; do not leave an older web/API process writing pins after the migration. Session-daemon restarts interrupt active sessions and terminals.
- 931253d: Avoid flashing the worktree list on mobile for single-worktree projects, and open Sessions without waiting for its contents to finish loading.
- bc290f2: Open the restored session's chat instead of the previously selected chat when restoring from the session list. Keep the list open if restoration fails or becomes stale.
- 7a6cb1d: Use the bottom safe area for vertically centred session statistics while keeping model and send controls above it.
- 05eb410: Allow scheduled agent tasks to select an optional model and thinking level. Use current session defaults when omitted, and record a visible notice when unavailable settings require a fallback before execution starts.
- Keep server plugin thinking-level declarations self-contained so plugin consumers do not need to resolve an internal Pi SDK dependency.
- 7a20ba5: Let agents stop, resume, and archive their tracked children through a single `manage_subsession` tool, and send messages to other sessions in the same project without creating a parent/child relationship. Session messaging is enabled by default and can be disabled independently with `sessionMessages` or `PI_WEB_SESSION_MESSAGES`. Children receive their parent’s session ID, and messages identify the sending session so recipients can reply without guessing identities. Automatic child notifications report idle or error state without forwarding final output or claiming the task is complete; agents can coordinate through messages or explicitly inspect a child’s output. Stop interrupts the current run without preventing later messages from starting another turn. Restart the session daemon after updating to enable the new tools.
- 9592313: Deliver session messages as steering and child lifecycle notices at safe turn boundaries so active agents can coordinate without waiting for their runs to finish.
- 95d67d5: Move persistent session warnings out of Chat into a Notices panel with a count and normal pin/hide preferences. The panel is available while warnings exist; immediate event notifications remain in Chat.
- 762bbfd: Update `pi-web install --dev` to use a supervised UI service group so a failed web or client process stops its sibling instead of leaving a partially running installation. Existing native development installations can adopt this by running `pi-web install --dev` from the updated checkout, retaining their existing `--config` option when applicable. Reinstalling services interrupts active sessions and terminals.
- 49459c0: Add a default-on option to skip pinned sessions during cleanup. Separate cleanup into rules and review steps with a single primary action on each, placing the run action after the proposal and selected totals in the scrolling review. Improve project selection, mobile layout, and preview safety, including preventing repeat execution of completed previews.
- 95d67d5: Prevent browser-driven chat scroll jumps by disabling native scroll anchoring while retaining the app's anchoring when older messages load.
- 0b39515: Deliver the default theme with the initial page so the app opens with its palette ready. Load other themes on demand, cache their assets, and retain a usable palette if loading fails. General settings load the full theme inventory with a retry option. Show a pulsing startup logo, static for reduced motion, with teal branding for stable instances and purple for development instances.

  Support declarative CSS-only theme packages without browser JavaScript or a server module. Existing theme IDs, saved preferences, and configuration precedence are preserved; legacy runtime themes remain supported but are deprecated.
- 95d67d5: Add supported styling hooks for conversation messages, renderer and completion choices, composer controls, navigation rows, and popup menus. Themes can distinguish current, unread, activity, selection, and submission states without changing layout or control behavior. Highlight the composer's default action only when its shortcut is valid and submission is available.

## 1.202610.8

### Patch Changes

- ac2c9b4: Return to Chat when collapsing the desktop workspace pane after selecting a tool, instead of expanding the tool into the conversation area. Preserve the selected tool for reopening.
- 3b6e0e6: Keep Reload before Actions in both desktop and mobile layouts.
- 5e6af1f: Reveal the selected file in the Files tree after reloads and file navigation. Preserve expanded folders, deliberate collapses, and tree scroll position when returning to Files, including after interrupted directory loads.
- 9b558dd: Make Git list and tree views easier to scan with status-coloured icons and markers, explicit conflict labels, and staged/unstaged hints.
- 574e915: Add optional read-only deployment defaults through `PI_WEB_DEFAULTS_CONFIG`, environment enforcement for core settings, and resettable saved overrides with source indicators in Settings. Enforce only supplied fields in supported configuration containers, preserve project path additions, and retain browser theme/localization choices while policy temporarily overrides them.

  **Upgrade notice — configuration compatibility:**

  - Boolean environment values must now be `true`/`false` (case-insensitive) or `1`/`0`. Replace arbitrary strings and empty values, or unset the variable; invalid values now fail startup. This includes `PI_WEB_SPAWN_SESSIONS`, `PI_WEB_SUBSESSIONS`, `PI_WEB_ASK_USER`, and `PI_WEB_ENVIRONMENT_FACTS`.
  - `PI_WEB_OFFLINE`, `PI_OFFLINE`, `PI_WEB_SKIP_VERSION_CHECK`, and `PI_SKIP_VERSION_CHECK` now use those boolean values instead of treating every nonempty string as enabled. In particular, `false` and `0` now disable the corresponding flag and may re-enable networking; use `true` or `1` to preserve an intentionally enabled flag.
  - Previously ignored unknown fields in `pathAccess`, `uploads`, and `attachments` are now rejected, including in project config. Remove unsupported fields or correct misspellings. Plugin-owned keys inside `settings` remain supported.
  - Environment-controlled settings are now read-only in Settings/API. Unset the controlling variable to allow saved overrides to change.
  - `extensionDialogsTimeoutMs` must not exceed `2147483647` milliseconds; use `0` to wait indefinitely.
  - Existing config paths and supported setting names remain valid. Legacy comma-separated allowed hosts, project path additions, project plugin setting overrides, and empty upload/attachment container inheritance are preserved. No automatic config or data migration is required.

  Keep deployment defaults separate from writable `PI_WEB_CONFIG`. Apply deployment environment settings to both services. Upgrade federated peers before relying on their enforcement metadata.
- 4d22289: Add audio playback in Files and let browser plugins contribute previewers for additional text and binary formats. Keep built-in previews, downloads, and text-file Raw views available; isolate preview failures and cancel obsolete work when switching files or views. Remove the redundant Original view for binary files.
- 9f6500f: Allow refreshed plugin UI builds to use the running backend during development without changing plugins. Keep exact browser/backend revision pairing by default outside the development launcher, and retain update-pending diagnostics when a daemon restart is needed.
- 5256056: Remove the optional Workspace Reviews example from the package. Keep the minimal workspace-provider example as the standalone plugin starting point.
- 4d22289: Add scoped plugin resource URLs for streaming generated documents, media, and other binary data through PI WEB, including remote machines and plugin-managed range responses. Plugins can provide bytes from their companion backend without exposing a separate HTTP port.
- c03b09d: Make toolbar bottom separators consistent across panels, including Files and Git.
- b480c21: Describe failed session daemon version checks without declaring the service down or recommending a restart. Retry automatically while the version is unknown, and stop replaying cached failed checks after the daemon recovers.

## 1.202610.7

### Patch Changes

- 3326a3f: Add optional comments to selected answers in Ask User forms. Preserve custom answers and comments when switching choices or reloading, and submit only active answers and comments left open.
- 2a5b572: Choose interface language, regional formatting, time zone, and clock style independently in General settings, with live examples. Administrators can set installation-wide defaults, while each browser can override or inherit individual preferences. Show only installed languages and make inherited values clear.
- c13214c: Keep session cleanup results visible above the dialog buttons instead of hiding them in the scrolling preview.
- 3951ab8: Add optional, best-effort Bun support for installed PI WEB, including terminals and services, while keeping Node.js as the default and recommended production choice. Show the runtime actually used in version and health reports, and clearly report unsupported timeout settings. Existing services need `pi-web install` again to adopt the new launchers; native Pi extensions may not work with Bun.
- 6ed0f05: Make controls consistently sized across mouse, touch, and pen input, keep attachment buttons compact, and make panel dividers easier to grab. Keep menus anchored and above surrounding content, improve dialog accessibility, and show the current model and selected sessions correctly from the start. Make nested-session labels less prominent and preserve drafts and completion behavior when switching sessions.
- 417c1ed: Fix PI WEB commands and standalone services failing after installation through Pi. Reuse the existing Pi installation and allow Pi upgrades and downgrades without requiring a separate engine.
- 0bce668: Refresh the product overview with desktop theme previews, tablet and phone screenshots, and a link to explore more device and theme combinations.
- 86dc575: Keep bundled Relays and Workflows available after PI WEB upgrades while preserving resource selections and intentionally removed packages.
- 380bdf0: Display formatted messages correctly when they return to view instead of leaving raw Markdown visible.
- 7efc197: Add live interface translation across navigation, conversations, settings, sign-in, session management, and built-in tools, including Files, Git, Terminal, Updates, Workflows, and Relay. Apply regional formatting to dates, counts, sizes, and costs, and support right-to-left navigation. Preserve drafts, selections, open content, original messages, commands, and diagnostic output when the language changes.
- 355a35e: Run updates in a dedicated maintenance terminal on the selected machine without requiring or using a project workspace. Show maintenance and workspace terminals together, allow update commands to be continued interactively, and avoid freezing when no project is selected. Keep terminal text fully visible and show selection and extra-key controls only on touch-capable devices.
- ef2537f: Add “Mark as unread” to session menus. Marking the open session unread keeps its indicator until you leave and return; pinning remains unchanged.
- 5a20cc1: Give installations recognizable names in Settings, including single-machine installations. Use remote installations' reported names unless locally overridden, and show the gateway name when installing PI WEB as an app.
- 49ddf3f: Allow plugins and language packs to provide translations that update immediately when the interface language changes. Keep the interface usable with English fallback if a language pack is missing, slow, or broken, including across machines running different plugin versions.
- 9333cec: Add an optional quiet conversation view under Settings → General → Chat display. Keep tool activity, thinking, results, and skill loads in one expandable live activity line instead of expanding each event while the agent works. Quiet mode is off by default and can also be set as an installation-wide default.
- b5aec33: Show clear local and network addresses at startup so PI WEB is easier to open from another device.
- c0c3b5c: Restore live conversation updates when returning to a browser tab and check visible conversations for missed updates. Preserve drafts and warn only when messages may be out of date or refreshing fails, avoiding warnings during brief reconnects.
- ce8115b: Fix removing packages configured with relative paths in Settings, including stale entries whose files are no longer on disk.
- 2fb19a0: Include optional Spanish and Swedish interface language packs. Enable a pack in PI WEB plugin settings, reload the browser, and choose its language under Language and region. Both packs are off by default and use English for missing translations.
- 4280484: Offer Photos, Camera, and Files choices when attaching content on touch devices, while keeping direct file selection for mouse users. Restore Enter inserting a new line by default on wide touch devices such as iPads, including when the touch keyboard automatically capitalizes text.

## 1.202610.6

### Patch Changes

- 995b701: Restore the visible caret when the empty chat input is focused.
- 4de7e81: Show a static dot beneath the chat navigation arrow while following live, making the state distinguishable without relying on colour.
- 478c5c5: Fix slash-command, file, and model completion menus appearing behind chat messages.

## 1.202610.5

### Patch Changes

- 9cdb2de: Add a built-in base theme for responsive layouts, shared controls, and transcripts, preserving the proportional chat input font, left-aligned Files rows, and consistent typography, spacing, and hover feedback alongside plugin and third-party styles. Render tables with unified message-surface backgrounds and stronger headers across colour schemes.

  Let themes override layout and control CSS and customise syntax colours, transcript surfaces, and UI/code fonts independently of status colours. Syntax deletions use the danger colour, with fallbacks for existing themes. Styling and layout selectors remain experimental.
- 52e8735: Make the chat composer full-width, with model and thinking controls on the left, send and stop on the right, navigation arrows at the top-right, and a compact attachment button at the bottom-right. Keep the input at least two lines tall and preserve padding when long drafts scroll. Place a shorter, 18px activity indicator across the chat/composer border without adding a gap or shifting the transcript.
- 5fb6e31: Keep the chat scrollbar visible over sticky event-group headers.
- e4bac59: Make Settings clearer and easier to use with explicit machine/browser scope, saved-versus-running plugin status, refresh and restart guidance, accessible controls, and flat sections with consistent buttons and gapless lists.

  Configure any registered machine without changing the active workspace or session, see its connection status, and confirm before discarding unsaved changes when switching targets. Preserve unsaved settings during refreshes and shortcut edits, and improve recovery from machine and project setup failures.
- 66663de: Link Pi package settings and the plugin guide to the community plugin directory so you can find packages to install.
- 8e2a143: Make navigation lists easier to scan with distinct grey section headers, continuous full-width rows, and leading activity and unread indicators that leave room for selection checkboxes. Remove excess space above Archived sessions and doubled separators between collapsed sections.

  Visually attach agent subsessions to their parent with a subtle connector and activity beside the disclosure label. Keep disclosure targets compact on desktop and larger on touch devices.
- 438f19e: Give Files, Terminal, Git, Tasks, and Relays compact desktop toolbars beneath the panel tabs, retaining larger touch targets. Give Relays document tabs and main navigation matching tab controls. Use consistent controls in Tasks, Captain's Log, and Updates, with clear focus and disabled states and readable update commands in narrow panels.

  Unify Files and Git trees with gapless 32px rows, matching indentation, icons, hover and selection feedback, and right-aligned Git change markers. Keep file rows compact on touch devices and make these patterns available in shared UI styles v1.
- 594fa84: Allow configuring the destination for new session archives with `sessionArchive.directory` or `PI_WEB_SESSION_ARCHIVE_DIR`. Restart the session daemon to apply changes; existing archives and the archive index stay in their current locations.
- a44a8b8: Add session naming controls for the model, token budget, thinking level, and timeout in Settings → Session daemon. Defaults remain the session's model, 24 tokens, minimal thinking, and a 10-second timeout. Saved changes apply to the next naming request without a restart and leave existing names unchanged.
- f27caed: Size Projects and Workspaces to their contents, each using at most one-third of the navigation area below the header and leaving the rest for Sessions. Long lists share the area equally. Drag a section divider to save a fixed height across navigation and reloads; double-click or double-tap to restore automatic sizing.

  Disable section resizing in one-column layouts without losing saved heights. Make dragging respond immediately when reversing at size limits, and use consistent thin resize highlights on desktop and touch devices.
- cad66ad: Make chat more compact with fewer repeated headings, nested outlines, and gaps. Distinguish user messages and replies with subtle theme-aware backgrounds and leading borders, while keeping errors clear. Align thinking, tool output, and question cards as full-width activity sections; keep ordinary text inset and skill loading in collapsible activity. Expand thinking panels by default while remembering individual collapse choices.
- bea1c3e: Keep project, workspace, and session action menus anchored to their buttons when rows move or the on-screen keyboard changes the viewport, and keep menus visible when their buttons scroll offscreen.
- 6545860: Refresh cached browser-only plugin files when a newly advertised module revision is requested, avoiding stale-cache 404 responses without restarting the web server.
- 8e2a143: Make sidebar rows, panel tabs, Git controls, and chat controls easier to click with larger contiguous targets and subtle separators instead of outlined chips. Unify navigation menus, session selection, cleanup, and new-session controls with compact toolbars while preserving native interactions and larger touch targets.

  Reduce header crowding by removing the separate PI WEB title and showing the Actions label only when space allows. Let the machine selector, Actions, and compact-layout context controls fill their header space.
- c0feb28: Preserve the working directory for projects inside Git repositories without enabling worktree management. Keep the Git panel available for the enclosing repository, and hide workspace controls for folder-only projects.
- 5b5d574: Keep workspace file refreshes tied to agent activity rather than conversation selection. Restore focus without changing views, and let Chat become ready independently of notification loading. Keep application refreshes pending until every requested refresh has finished, preserving independent failures.
- 79d0498: Add MCP login and logout actions with a server picker and per-server controls in Settings → MCP, separate from model-provider authentication. Show the selected server and authentication outcome. Login may reuse valid credentials; logout removes local Pi credentials and disconnects without disabling the server or revoking provider access.

  Restart the session daemon after updating to activate this flow; restarting interrupts active sessions and terminals.
- 3eccec7: Skip the workspace selection step in mobile navigation when a project has only one workspace. Open Sessions directly while keeping Workspaces available to open manually.
- 0f6375d: Add browser and server plugin API v5 with read-only project, workspace, and session catalogs and machine-, project-, and workspace-scoped backend access. Let companion extension tools reuse their plugin's backend request and channel handlers through `createCompanionBackend`, without custom networking. Deliver companion channel data only after opening succeeds.

  Keep deprecated browser v4 and server v3 plugins supported, including v4 token-based themes and compatible independently versioned capabilities. New stylesheet, syntax-highlighter, and renderer contribution fields require v5.

  After updating PI WEB, manually restart the session daemon when safe to enable the backend capabilities and companion helper. Restarting interrupts active sessions and terminals.
- 8ba3796: Add Paper and Graphite themes with neutral grey surfaces, minimal colour, and an option to follow the system light/dark preference. Show the saved theme as selected when opening theme settings.
- b13cd34: Add local syntax highlighting for common languages in chat code blocks. Let plugins extend the bundled Highlighted renderer with language grammars or offer independent highlighting renderers, and refresh previews when grammars change. Add Mermaid source highlighting alongside the Diagram renderer for Mermaid blocks and `.mmd`/`.mermaid` files.

  Keep Raw source unhighlighted and copied source unchanged. Default to the last discovered matching automatic renderer while preserving explicit choices.
- b1e33ac: Restore the session list and selection before loading chat, and defer hidden chats until they become visible. Show chat content before formatting and plugin previews finish, deferring offscreen enhancements and collapsed details while preserving disclosure choices and source controls.
- 5588ed6: Add back and fork actions to question cards so you can answer again without retaining the previous answer on the new branch.
- 5c6f408: Show compaction cancellation as informational feedback, not an error. Keep manual and automatic compaction failures and cancellations in the session notification inbox across browser refreshes, without duplicate transcript errors or command output. Show concise failure messages and send technical details to the browser console.
- 1c803ab: Keep automatic session navigation out of collapsed groups when archiving, deleting, refreshing sessions, or returning to a workspace whose remembered session is no longer available. Clear the selection when no visible replacement is available, while preserving explicit user and plugin navigation.
- e595782: Keep narrow sidebars usable with a 260px minimum width and a compact machine selector that prioritizes the machine name. Fade offline machines instead of showing an online dot, show activity and unread attention from other machines separately, and allow full machine names to wrap in the dropdown.
- 8646ca7: Remove the suggested-input panel from chat. Go back restores selected user messages directly into the editor and warns before replacing an unsent draft. Going back to other messages preserves the draft without a replacement warning.
- b13cd34: Show all matching renderer views as named buttons alongside Raw in Files and chat, using plugin titles such as Highlighted instead of a generic Preview label. Click a view to activate it, and scroll the button row horizontally when space is limited.
- d519834: Use consistent, touch-friendly controls for chat notifications, attachments, and questions. Keep queued-message copy feedback temporary and scoped to its session instead of adding persistent “Copied” messages to the transcript.
- 3d0bb92: Unify model, thinking, Actions, Navigation, login, and project/machine setup dialogs with consistent headers, full-row choices, fields, and action controls while preserving keyboard and form behaviour. Show pinned destinations and starred defaults through icons without persistent button backgrounds, retaining hover, focus, and selection feedback.

  Keep action groups beside descriptions—or titles when there is no description—instead of adding a third line, with wrapping on narrow screens.
- 497b45d: Add file-based plugin and selected-theme stylesheets with relative asset URLs, bounded loading, visible failure diagnostics, and preserved local SVG references. Apply ready files without waiting for unrelated loads or failures, and allow failed files to retry. Built-in Dark, Light, and Classic themes now use CSS palettes through the same contribution API.

  Let plugins opt shadow roots into host-managed shared buttons, selects, toolbars, tabs, and file trees without bundling a UI library or copying CSS. Provide Lit and plain-DOM integration helpers and stylesheet-change subscriptions; keep open terminal palettes in sync with theme changes. Shared styling, theme properties, and layout remain experimental.
- 11ac67d: Separate the short plugin overview from the implementation reference, with a copyable prompt for asking an agent to build a plugin.
- 3cc8093: Skip reinstalling packages and restarting services when a global npm installation is already at the latest PI WEB version. Use `pi-web update --force` for an intentional reinstall.
- ce65581: Put chat message actions behind a bottom-right ellipsis button. Reveal a single row of icons on click and show message information below the text, without reserving an action row or text column. Keep larger touch targets and a background matching the message when actions are open.
- 98a246b: Fix active session message counts dropping after compaction by counting transcript history rather than the shortened model context.
- 112aecc: Keep streamed assistant messages from appearing twice when tool events intervene, and preserve their identity and metadata across reconnects.
- 2b8000f: Show tool images as compact thumbnails and combine consecutive image outputs into one strip and gallery. Keep individual source details and actions available, with previous/next controls, arrow-key and swipe navigation, and focus restored to the selected thumbnail on close.
- da7d273: Move panel collapse and expand buttons into the top navigation bars, preserving keyboard focus when panels toggle and keeping resizing on vertical separators. Show only one set of workspace tool tabs when the workspace column is collapsed or the window is narrow.
- 3f9fe20: Add a Create Worktree dialog to choose a base branch and describe the work. Submit the `/worktree` prompt in a fresh conversation in the project's main workspace without changing the current conversation or draft. Restart the session daemon after updating to activate this flow; restarting interrupts active sessions and terminals.

## 1.202610.4

### Patch Changes

- 8f5ca72: Fix Moonshot-compatible providers rejecting the first request because session-spawning and Relay dispatch tools omit the string type from their thinking-level options.

## 1.202610.3

### Patch Changes

- 5c682d1: Add opt-in instance namespaces for Git workspace-discovery hooks and ownership records without changing existing production registrations. Docker dev defaults to the `dev` namespace.
- 493841b: Update runtime dependencies and keep Captain's Log and the session-bridge example compatible with Pi 1.2 custom-message startup events.
- f25db9a: Add copy, recall, remove, and Steer/Queue controls to pending session messages. Recall restores only the text and clears later messages in delivery order, with an attachment-loss warning only when the recalled message has attachments. Switching modes appends to the destination queue. Show attachment indicators and counts on queued messages without loading previews, and use consistent control icons with accessible labels and tooltips. When the runtime cannot safely support individual queue controls, disable Recall, Remove, and Steer/Queue switches and show the reason while keeping Copy and Clear queue available.
- 5843f4f: Remove the sidebar preference-saving notice to prevent flickering when opening a project for the first time after a page reload.
- 5e3013f: Preserve streaming message elements when replies are finalized to prevent the chat viewport from jumping to the previous message.

## 1.202610.2

### Patch Changes

- 1e15853: Add application-wide plugin tabs, making Info and Updates available without a selected workspace. Expand the browser plugin API with selection subscriptions, project listings, and directory suggestions.
- 951686d: Automatically discover new Git worktrees on supported Git builds (Git 2.54+), with configurable opt-out settings. Keep workspace lists up to date after reconnects and prevent deleted worktrees from reappearing.
- b5d734a: Prevent duplicate session rows when recovering an empty browser-cached session.
- 4106a4f: Keep long skill paths scrollable inside their cards without creating horizontal scrolling in the chat area.
- 5362e78: Fix session selection so “Select all” includes collapsed subsessions in the current or archived section. Selecting a collapsed parent also selects its hidden children, keeping selection counts and bulk actions consistent.
- f51147b: Add a configurable theme default and Theme controls in Settings → General: use a theme on this device, set it as the default, or follow the default without overriding saved device choices.
- dc40959: Fix native checkout updates when run from another project by installing dependencies and building in the PI WEB checkout.
- 6d68caa: Save agent question forms in the conversation so they survive session-daemon restarts. Keep earlier forms available for read-only review, with only the latest pending questions open for answers.
- d9f0db5: Require full session IDs in URLs, plugin navigation, and session API lookups. Update abbreviated bookmarks and integrations; shortened IDs no longer resolve sessions.
- 061ac7e: Fix extension commands that fork or rewind conversations, and recover conversation changes after reconnects without replacing drafts. Show message actions once per message, preserve intervening history when navigating, and restore Go back text without overwriting unsent input.
- 15c13a4: Fix Markdown files getting stuck on “Loading…” in Preview mode when the Files plugin runs alongside the development web UI.
- dfdd09e: Fix iPhone keyboards treating the empty prompt hint as existing input.
- 90fc32f: Update runtime dependencies and bundled diagram rendering, and verify the Pi integration against SDK 1.1.0.
- 00c964f: Let plugins add chat message actions, including actions on streaming messages and temporary success feedback. Move Copy, Fork, and Go back onto the shared plugin API while preserving their existing safeguards.
- bf7af9f: Add the removable Workflows package with a `/worktree` prompt and a Create Worktree shortcut for preparing new worktrees from a task description.
- 4a45865: Let plugins update individual navigation selections without resetting unrelated panels or sessions. Opening a Relay from its session label no longer reloads the current chat.
- 3cde79a: Save custom project and workspace ordering, and add pinning and reordering for top-level session trees.
- 02d24ec: Let plugins add removable context chips to the chat composer. Include their text when sending, and keep them available if a send fails.
- bebe715: Collapse agent subsessions by default while keeping user-created forks and clones visible. Show activity and unread indicators for hidden descendants, keep collapsed chips stable, and fix session-list scrollbar and menu overlap.
- 9f104dd: Make ignored extension provider changes easier to diagnose with clearer daemon-log warnings and recovery guidance, without repeated warnings for unchanged providers.
- f685d2a: Show a dismissible notice when another PI WEB instance is using a session, keeping the transcript readable and preserving drafts and attachments.
- 280124d: Restore diagram rendering controls when plugins finish loading after a session reload, without requiring navigation away and back.
- 4bd0953: Add `dispatch_relay` to hand off Relay work from saved packets, with session links back to the packet. Simplify Relay guidance around an agreed goal, compact handovers, and a fresh-context final review.
- 6ed051e: Remove legacy panel aliases and historical panel links. Plugins must remove `routeAliases` and `navigationAliases` to register, and saved links must use current panel IDs; see the [panel migration guide](https://pi-web.dev/plugins#panel-and-tab-navigation).
- 93817d7: Avoid Pi's host-provided TypeBox dependency warning when loading PI WEB as a Pi package, while preserving the standalone server's TypeBox dependency.
- 0438390: Let plugins add compact labels and links to session rows, backed by public metadata saved with conversations and available in archived listings.
- b50ca79: Improve iPad chat scrolling with code-block headers and accessible Copy controls, including when a rendered preview is visible.
- 70049c9: Automatically recover temporary conversation and session-list network failures when returning to the app or reconnecting, showing Retry only if recovery fails.
- f6afa1a: Keep chat reading positions stable when loading older history, returning to a conversation, or loading images. Prevent repeated automatic history loading while the view stays at the top.
- c6ae2d3: Recover session and subsession activity indicators after returning to a backgrounded tab or reconnecting, without opening each session.
- 5275ca4: Default the keyboard send shortcut to Steer while the agent is responding, with a setting to choose Follow-up instead. Highlight the action currently assigned to the shortcut.
- 7a7d6ea: Use a tabbed two-column layout when the workspace column is collapsed, and remember collapsed columns across reloads. Keep panel tabs a consistent height with or without icons and badges.
- 13e59fb: Fix repeated Terminal panel reloads when navigating to a terminal that is no longer available.
- 485a861: Prevent duplicate delivery of tracked subsession results. Return completed results promptly even while other subsessions are still working.
- 33fd87f: Add jump-to-top and jump-to-end controls that show when chat is following live updates. Keep following reliably as content changes without interrupting paused reading.

## 1.202610.1

### Patch Changes

- 4c3574f: Enable Pi's built-in MCP, codemode, and tool-search extensions in PI WEB sessions, respecting built-in disable settings and replacement extensions.
- a0a7c3b: Remove the extra bottom spacing below the compacting-history notice when it is the last card in the chat.
- 134ce2e: Require Pi 1.x for all Pi SDK dependencies and bundled companions; Pi 0.x is no longer supported, and Pi 2.x is outside the supported range. Update Pi and PI WEB together, then restart the web/API service before the session daemon. Restarting the daemon interrupts active sessions.

  Keep run-ending question and subsession-yield tools out of codemode scripts, preserve Pi's recorded thinking level, and keep nested tool calls attached to their parent transcript result across reconnects. Explicitly reject virtual-model routers because their session-bound context cannot safely use PI WEB's shared model runtime; select a physical model instead.

- 77951f8: Apply Pi extension Markdown transformers to completed and historical transcript text without changing original messages. Live partial responses remain untransformed until completion.
- d33a2fc: Add `pi-web update` as the shared update entry point for the CLI and Updates panel, with installation-aware handling, clean-checkout fast-forward updates, and explicit confirmation before disruptive updates. Keep nested Linux and macOS restarts detached from the initiating terminal. Add `pi-web version --check` to report the latest available npm release.

## 1.202610.0

### Patch Changes

- d4bff09: Show chat activity in a compact, bottom-centered overlay attached to the input divider, without shifting the transcript when it appears or disappears. Hide the indicator and remove its reserved bottom padding while idle, giving conversations more vertical space, especially on phones.
- cf23269: Wake waiting parent sessions when a tracked child's prompt fails before its agent starts, and include the failure reason in the completion notice without notifying for standalone commands or compaction.
- fa56a98: Clean up orphan unread completions in the background after project/workspace removal or new completions, preventing permanently stuck indicators. Cleanup is coalesced with a one-minute delay and skips empty catalogs; ordinary reads do not trigger workspace scans. When workspace discovery is complete, re-adding a project first clears historical orphan unread state. Session and project files are preserved. Project add/remove operations now require the session daemon.
- 5cd88b5: Refresh the workspace session list when the app returns to the foreground or reconnects, so sessions created while disconnected appear without a page reload.
- 3519535: Serve content-hashed client assets under `assets/` with an immutable one-year cache policy so reloads skip revalidating them. The app shell and other static files keep revalidating, so new releases are still picked up on the next load.
- 92d3eee: Display workspace images inline in chat, and let users load images outside the workspace by clicking a path-labelled placeholder that is replaced by the image. Remember explicitly shown images when revisiting the same message in the tab for 15 minutes.
- f308a51: Load image-heavy chats faster by fetching transcript images separately as they approach the viewport, with consistent placeholders and retry controls. Support local and remote sessions without changing Pi's stored transcripts.
- cf23269: Show selected-session transcripts without waiting for notifications, and keep later chat refreshes and live assistant output responsive while notifications are slow to load. Notification updates and error reporting are preserved.
- b10a462: Load browser plugin modules in parallel instead of one at a time to reduce startup delays on high-latency links. A required Terminal plugin still loads alone first, and plugins still register in manifest order.
- 1e8f5c8: Add `context.navigate(destination)` for browser plugin actions and workspace panels, using normal host navigation and unavailable-destination UI. Captain's Log translations now offer an Open source session action.
- dd77161: Keep new user messages and assistant responses correctly separated during background refreshes and reconnects, without losing or duplicating streamed text.
- cf23269: Allow adding healthy projects when an unrelated workspace provider fails or returns incomplete results. Preserve unread completions until workspace discovery recovers, with logged cleanup retries; durable cleanup failures still block admission.
- a923302: Dismiss unanswered questions when a queued chat message reaches the conversation, including questions posted after the message was queued.
- 0e4d29c: Keep project and machine dialog actions reachable on short phone screens by fitting dialogs within their padded backdrop and allowing project content to scroll. Fit model, authentication, and command pickers to the available backdrop height as well.
- cf23269: Restrict federated session media to supported raster images and prevent remote error pages or weak security headers from serving executable content.
- b458d6a: Restore project, workspace, and session URLs without waiting for plugin modules to load. Routes that name a workspace tool now also restore their selection immediately and wait for plugins only to resolve the tool, so opening a session link on a slow connection no longer blocks on every plugin download.
- 25377c9: Release the previous transcript's DOM when switching sessions or machines, preventing retained marker nodes from accumulating during repeated navigation while preserving incremental updates within the current session.
- 055291b: Allow instructed thinking-level overrides when spawning independent sessions or tracked subsessions. Omitted levels still inherit from the parent, and valid levels are adjusted to the selected model's capabilities.
- 044defb: Keep the current session selected when an older machine navigation finishes loading after you navigate away and back.
- cf23269: Fix local Markdown images in Windows workspaces, including remote machines and network shares, so workspace images load normally and outside images retain valid paths and approval controls.

## 1.202609.1

### Patch Changes

- 5428a33: Order archived sessions by newest activity, consistent with active sessions, and process bulk archives oldest first using existing metadata without reading archived transcripts.
- 158c834: Bound session-list first-message previews to prevent oversized sidebar payloads while preserving complete session data.
- 0817e8b: Make Files an enabled-by-default bundled browser plugin that can be disabled independently. Preserve workspace browsing, previews, downloads, and cancellable uploads; disabling the panel leaves workspace-file access available to attachments and other plugins.
- 2e8fd91: Add confirmed Clone and Go back shortcuts beside Copy on persisted chat messages.
- 00f5b80: Open relative chat Markdown file links (including `./` paths and redundant separators) and absolute paths inside the session workspace in the Files panel through an optional plugin file-opening hook. Keep downloads as the fallback when no enabled panel handles the file, and for modifier/new-tab clicks. Preserve web, email, anchor, and other root-relative links.
- a18b194: Show all matching slash commands and skills in scrollable autocomplete instead of limiting results to twelve. Display prompt-template argument hints beside commands and as editor ghost text after selection, including hints for `/name` and `/compact`.
- cd467f4: Allow agents to stop or restart their hosting session daemon when explicitly authorized by the user, with interruption warnings and detached scheduling guidance.
- c73b9d4: Deliver Terminal as a required bundled browser/server plugin while preserving shell panels, replay, reconnect, command execution, and selected-machine workflows. Pair browser and server revisions, scope requests and streaming channels to the workspace, and provide safe-start recovery when Terminal cannot activate.
- 3625a62: Fix web app manifest loading behind authenticating reverse proxies by including credentials in manifest requests.
- 4553f81: Keep Terminal shell selection and URLs correct when switching projects or workspaces, starting or closing shells, and reconnecting during overlapping loads. Prevent superseded Terminal navigation from starting an unwanted shell or overwriting a newer selection.
- 77c4f52: Add independently configurable desktop and touch-or-narrow-screen send-message shortcuts in Settings → Keyboard. Support Gmail-style app shortcuts such as `g p`, without intercepting ordinary typing in editable fields.
- 702a4b8: Keep spawned sessions and Relay handoffs on the inherited model unless their instructions request a specific model or a model choice.
- 551b106: Let plugin backends create visible hosted conversations without an initial prompt and exchange native Pi package events with new or explicitly selected existing sessions. Conversations survive initial completion and plugin disposal; disconnecting a plugin does not stop agent work. Wait for extension startup before accepting work, and report provider failures and retry cancellation accurately.
- bb77eff: Allow unrelated environment variables when checking managed systemd services while still rejecting directly configured `PI_WEB_CONFIG` mismatches. Accept `EnvironmentFile=` with a nonfatal warning that file-based config overrides cannot be verified; readiness checks use the installed config path unless explicitly overridden for the command.

  When restarting managed services, wait for the web/UI service to become ready before restarting the session daemon. If web startup fails, leave the daemon untouched. Development startup follows the same ordering and allows extra time for plugin builds.

- aa1d06c: Constrain markdown-rendered images to the message card width: add `img { max-width: 100%; }` to the formatted-text markdown styles so wide embedded screenshots no longer overflow the transcript card and viewport.
- 9505966: Introduce browser plugin API v4 and server plugin API v3, with dependency-aware lifecycles, typed capabilities, exact-package peer requests and channels, persistent plugin storage directories, and live workspace access. Plugin authors also get a typed selected-session snapshot and early validation of required hosted-session capabilities. Shipped examples and Captain's Log require PI WEB `^1.202609.1`, excluding earlier releases without these APIs.

  **Breaking change for plugins:** Existing plugins must be adapted to this version of PI WEB. Previous plugin API versions are not compatible.

- b06952b: Replace the session-bridge greeting example with an opt-in Workspace Reviews Pi package. Review uncommitted workspace changes in a dedicated session, save correlated findings or failure status in plugin-owned storage, and browse saved reviews as plain text. The package is not installed by default.
- bc574ea: Make Relay development legs prioritize usable behaviour, connect necessary prerequisites, and reserve research-only work for concrete implementation blockers.
- 2d64b8a: Support Pi 0.87's transcript-based SDK, including automatic session titles. Require Pi 0.87.0 or newer.
- 2d64b8a: Display visible messages and compaction summaries appended by Pi extension boundaries in live chat without requiring a reconnect.
- c7b20b9: Add tab pinning across desktop and mobile navigation, with all tabs shown when none are pinned, plus an independent option to collapse mobile tabs into a searchable navigation menu. Preserve breadcrumbs, separate actions, and pin preferences across layouts; show only layout-relevant destinations and highlight the menu when it contains the active hidden tab. Open Navigation is available in Actions and can be assigned a keyboard shortcut.
- 28c778e: Add star controls to the model and thinking-level selectors to save defaults for new sessions without changing the current session.
- 7085035: Reject symlinked saved records on Windows in Captain's Log and the workspace review example, matching their behavior on Unix.
- Let server plugins report project-, workspace-, and session-scoped notices with clear plugin attribution. Validate and limit retained plugin notices without displacing core notices, stop accepting reports after plugin shutdown, and preserve Terminal workspace-removal failure messages.
- c139779: Preserve explicit project trust choices when navigation changes while adding a project, and report failures to save those choices.
- 851bb2f: Preserve requested URLs for unavailable machines, projects, workspaces, sessions, and tools instead of silently showing a different destination. Show failures in the requested content area and leave valid tabs available for recovery. Unknown views show a warning and a responsive display fallback without rewriting the URL; the warning clears on valid navigation. Panel selection (`view=navigation|chat|workspace`) is now separate from workspace tab selection (`tool`); old URLs that put a tab ID in `view` need updating.
- 628da41: Close pending questions when /tree moves to a different conversation position, without waking the agent or adding messages to the selected branch.
- e65b9ce: Reduce unnecessary interface updates during session activity and background terminal/Git refreshes. Preserve session row identity when lists change, and keep background Git refreshes from flashing loading controls.
- 5e96917: Give sessions being created a unique URL and safely replace it when ready, preserving tool/view changes without taking over navigation elsewhere. Recover expired creation links without starting another session.
- 1ba2d03: Add Captain's Log, an optional prebuilt Pi package that retells the selected conversation's last completed assistant reply as a pirate briefing without changing the original. Install it from Available packages and explicitly enable its plugin; no compilation is required. Its one-button panel creates or reuses a dedicated conversation, preserves previous results, and displays Markdown without executing embedded HTML or loading remote images.
- becd39e: Add plugin-provided previews to chat Markdown, Files Markdown previews, and standalone text files, including bundled Mermaid diagrams rendered locally in a network-blocked sandbox. Previews default to manual rendering unless a plugin opts into automatic rendering; raw source and copying remain available during streaming or failures.

  Choose a renderer and switch between Render and Raw per diagram or file. Files respects saved Raw/Preview preferences and URL overrides, with scrollable previews and a pinned header. Chat remembers explicit per-diagram choices in the current tab for 15 minutes; changed source or unavailable renderers clear those choices.

- 7ae2bd5: Show an advisory notice when a shared session was recently active in another PI WEB instance, helping users avoid working on the same conversation in both instances at once. Detection is best-effort and does not lock the session or prevent concurrent work.
- a7c8339: Keep the address bar and displayed machine, project, workspace, session, and tool aligned during overlapping navigation and loading. Preserve loaded lists when switching views, and prevent stale results, plugin failures, or session recovery from replacing a newer destination. Fix archive and history navigation from abbreviated session links, and preserve the selected session during cached-session recovery.

## 1.202609.0

### Patch Changes

- c34b0a3: Add an `attachments.defaultFolder` config key to customize where chat-composer prompt attachments are saved, mirroring `uploads.defaultFolder`: set it in the global config file or Settings → General for the selected machine, override it per project in `<project>/.pi-web/config.json`, and see the workspace-effective folder in the composer's "Save to …" delivery option. Without configuration, attachments are still saved to `.pi-web/attachments`, and an explicit per-request folder keeps winning over the configured default.
- 9ce008b: Make the running instance identifiable at a glance where no browser chrome helps. In an installed PWA window, the header shows a machine control: a dropdown listing every machine with its own favicon (dimmed when offline) when a choice exists, or a static bubble with the instance favicon and gateway address when only the local machine exists; the mobile breadcrumb leads with a Machine chip carrying the same identity. In a regular browser tab the location indicators stay hidden and the machine control remains a pure selector. Development deployments (Docker dev mode or a source checkout) recolor the favicon and PWA icons purple and install the PWA as "PI WEB (dev)".
- 61c4684: Add `interactive-widget=resizes-content` to the viewport meta so Chromium-based mobile browsers resize the layout viewport while the on-screen keyboard is open, keeping the prompt composer visible above the keyboard. Browsers that ignore the directive keep their current behaviour.
- 24e1e22: Support Pi SDK 0.85.x and exclude the broken `@earendil-works/pi-coding-agent` 0.85.0 release from the peer range: its published package could not be loaded at all, which prevented PI WEB from starting. Fresh installs now resolve Pi SDK 0.85.1 or later, while existing 0.84.x installs remain supported. A new package-integrity test also makes this class of upstream packaging defect surface as a single clear test failure during development.
- c9c06ea: Bound the idle-session transcript snapshot cache so a long-running session daemon no longer accumulates the parsed transcript of every session ever polled; snapshots are now evicted least-recently-used first past a small limit.

  Fix status and message reads for idle sessions whose transcript file does not exist on disk (never persisted yet, or removed externally): they now serve the live runtime branch instead of failing.

  Speed up polling of an idle session whose transcript file keeps growing: when another process appends to the file, only the appended bytes are read and parsed instead of the whole transcript being re-read every few seconds. Any change other than a pure append (replacement, truncation, in-place rewrite) still triggers a full re-read.

  Stop polling of a never-persisted session from rescanning its session directory on every tick: transcript file resolution is now throttled, so an idle in-memory session polls at constant cost while still noticing a transcript file that appears later.

  Stop a failing background poll of the selected session from churning the global error banner every few seconds: automatic poll failures are now only logged, while user-triggered refreshes still report errors.

  Skip redundant work when a poll of the selected session changes nothing: a tick whose messages, status, and in-flight partial all match what is already shown no longer re-merges history, rewrites the cached transcript, or re-renders.

- 2e7fa58: Keep no-summary session-tree navigation on the selected branch and restore active user or custom-message text for editing.
- d2e74d5: Preserve line breaks and indentation in supporting question and option details shown by `ask_user` forms and transcript records, with supporting text aligned beneath each question and placed closer to it.
- 7149fe4: Keep selected sessions current when another Pi process appends to their transcript, without replacing active Pi Web runtimes.
- cf7cb35: Split Relay into a tool-agnostic foundation and an opinionated `relay-runner` software-delivery profile, make `/relay` build reviewable drafts and require explicit approval only before dispatch without pre-planning the chain, keep charters centered on goals and scope edges while project guidance owns quality, retain `/relay-worktree` as a compatibility alias, make handoff the final operational action while allowing a dispatch summary, require review, approval, and delivery before Relay completion, and treat two whole-work review attempts as normal while reserving a third for a justified contingency before human intervention.
- 5cc9b2a: Keep authentication failures associated with the machine that owns the login or logout operation instead of replacing unrelated global feedback.
- 31e4120: Keep browser error feedback associated with its workspace or session, and avoid duplicating workspace-removal failures already recorded as server notices while preserving feedback when the session daemon is unavailable.
- 317418c: Keep machine and project browser failures associated with their owning context instead of replacing unrelated global feedback.
- dddb9d4: Show server-owned notices only in their relevant project, workspace, or session context.
- 238e8df: Show failed workspace removals as dismissible server-owned notices that survive browser and API restarts.
- 88da8a1: Tolerate package-owned global systemd drop-ins when inspecting managed services, so `pi-web install`, `start`, and `doctor` work on stock Fedora and Bluefin (whose `service.d/10-timeout-abort.conf` applies to every user service). Overrides that alter the managed environment still fail closed.
- 460a04b: Rework the Updates workspace tab so it presents a single prominent action: when an update or restart is available, the recommended command now sits at the top with the status notices folded in as context, installed services stay in the middle, and optional finer-control commands move to the bottom. Notices no longer carry their own command buttons, so the panel never shows two competing recommended actions.

## 1.202608.2

### Upgrade warnings

- **Breaking project-trust default — existing projects may need to be trusted again:** PI WEB now always enforces Pi's project-trust model and removes the `respectProjectTrust` opt-in environment variable and config key. After upgrading, a workspace without a saved trust decision becomes untrusted, so its project-local `.pi/` resources do not load until you trust the workspace from the workspace menu or while adding the project, or set `defaultProjectTrust` to `always`.
- **Restart the session daemon after upgrading** on every machine so the project-trust enforcement, enabled-model synchronization, Pi version reporting, and Relay package auto-installation take effect.

### Patch Changes

- 62f704a: Add a search box to the provider selection list in the authentication dialog, so long subscription/credential provider lists can be narrowed by name or id. The search also applies to the stored-credential removal step.
- 2d60542: Make `pi-web doctor` exit nonzero when an installed Web/UI or session daemon component is unavailable or stale (restart needed), instead of only reporting it in the version section. Machines with no PI WEB services installed keep the previous informational behavior.
- 0b6497b: Trim surrounding whitespace from the path when adding a project, so the stored project matches the path the trust preview showed and no whitespace-padded folder is created.
- e31d283: Fix the Add Project dialog showing "Loading folders…" forever without folder suggestions once a path was typed.
- 70cb7ee: Fix pending file/image attachments in the chat composer leaking into other sessions when switching sessions, or vanishing while a new session was still being provisioned.
- 7344b31: Fix the prompt editor caret height before any text is entered, and keep the caret and selection highlight colors readable in every theme.
- 321de5d: Honor pi's global and project `enabledModels` settings in session model selection and cycling.
- 3369cc9: **Breaking change — existing projects may need to be trusted again.** PI WEB now always honors Pi's project-trust model and removes the `respectProjectTrust` opt-in environment variable and config key. After upgrading, an existing workspace without a saved trust decision becomes untrusted by default, so its project-local `.pi/` resources — settings, extensions, skills, prompts, themes, `SYSTEM.md`, and `APPEND_SYSTEM.md` — do not load until you trust the workspace or set `defaultProjectTrust` to `always`.

  At session start, project-local `.pi/` resources load only when the workspace is trusted. Trust is resolved the way `pi` resolves it with no browser prompt: a saved decision in the agent directory's `trust.json` wins, a user/global extension may decide through the `project_trust` event (and request that the choice be remembered), and otherwise `defaultProjectTrust` applies. With `ask` or no decision, a workspace is untrusted, matching headless `pi`.

  You can trust a workspace from the new workspace-menu toggle or when adding a project; both link to the project-trust documentation. The trust routes are federated, so the toggle reads and stores the decision on the machine where the workspace runs.

- 6db7a72: Report the Pi coding agent version in use: the Info panel and its diagnostics action now show the Pi version loaded by each PI WEB component (flagging when the session daemon runs a different one), the status/version API exposes it per component, and the `pi-web` CLI version report prints it.
- 5ceeeac: Keep the session bulk-selection toolbar visible while scrolling and use consistent scroll-edge shadows as project, workspace, and session rows pass beneath fixed navigation controls.
- 679a956: Add an Enabled / All models toggle to the session model picker. All-models mode lists the machine's full model catalog — enabled models first — with a per-model checkbox that adds or removes the model from Pi's enabled-models list (the same setting the Pi TUI edits), and search keeps filtering in both modes. Picking a model keeps its current behavior.
- e71cc3c: Improve the model picker's All models view with stable natural row positions and an atomic Select all / Deselect all action. Membership edits now preserve the user's scroll position instead of moving the edited model, and rows change availability without switching models or closing the dialog.
- db0202c: Make the shipped Relay prompts preserve a minimal agreed scope, apply a proportionate quality bar that favors observable and recoverable failure over speculative edge-case automation, plan adaptive context-contained legs instead of a fixed session sequence, carry review dispositions across reviewers, permit explicitly bounded transitional checkpoints, discover each repository's delivery workflow, keep whole-work review report-only, and track structured handoff identifiers durably.
- 1e52e0b: Recognize Relay handoff session names whose leg identifiers contain letters or dashes.
- fb0b28e: Ship Relay as the standalone `@jmfederico/pi-relay` Pi package, sourced from `pi-packages/relays/` and included at `dist/pi-packages/relays/`. Installing the package provides `/relay`, `/relay-worktree`, the `relay` skill, and the Relays PI WEB browser panel/action; Pi package removal removes those package contributions, while `plugins.relays.enabled` only shows or hides the browser panel/action. At session-daemon startup, PI WEB auto-installs Relay for the active agent profile unless that profile previously removed it from **Settings → Pi packages**, and **Available packages** offers one-click reinstall. The shipped path also supports explicit `pi install <path>` outside PI WEB; publishing `@jmfederico/pi-relay` to npm remains deferred.
- b4f68fb: Fix `pi-web restart` on macOS reporting success while LaunchAgents could disappear: the CLI now waits for each `launchctl bootout` to finish unloading before re-bootstrapping the service instead of racing launchd's asynchronous teardown, and the install path settles the same way. `pi-web start` and `pi-web restart` now also verify on macOS and Linux that each service is actually running and responsive (web/API endpoint, session daemon health), exiting nonzero and naming the unready service instead of succeeding silently. These readiness checks and `pi-web doctor` automatically use the custom config path persisted by `pi-web install --config` unless the command is invoked with a nonempty `PI_WEB_CONFIG` override, and fail safely when the service manager has a conflicting loaded definition; malformed systemd environment entries are rejected without stalling lifecycle commands.
- 5d40701: Synchronize global enabled-model selections across active sessions without requiring sessions to be reopened, while keeping workspace `.pi/settings.json` overrides isolated and read-only in the picker.

## 1.202608.1

### Upgrade warnings

- **Browser plugin API v1 → v2:** browser plugin entries must now declare `apiVersion: 2`; v1 entries are rejected without a compatibility shim. The deprecated browser-v1 aliases were removed: use `refreshWorkspacePanels()` with `onInvalidate()`, the provider-authored `workspace.label`, and `workspace.provider.metadata` instead of `isGitRepo`, `isGitWorktree`, or top-level `workspace.branch`. The `plugin-api/unstable` package export is gone, and browser packages must declare a safe `browserRoot` with canonical relative module paths. The server plugin API stays on v1. Update any installed browser plugins when you update PI WEB.
- **Federated deployments must upgrade together:** machine federation breaks across versions in both upgrade orders. The workspace listing route now answers with a provider resolution object, so an older gateway cannot open any project on an updated machine and an updated gateway cannot open any project on an older machine (the machine still reports online and its settings, files, terminals, and sessions still load). Older gateways also lose Git status/diff on updated machines, and workspace deletion requires a host-issued confirmation from the same release. Upgrade gateways and remote machines together, then manually restart `pi-web-sessiond.service` on each target and reload the browser — a web/API restart alone is insufficient.
- **Requires Pi Coding Agent `>=0.84.0`:** update Pi before updating PI WEB.
- **Breaking configuration change:** the `agent.command` config key and `PI_WEB_AGENT_COMMAND` no longer do anything, and `PI_WEB_AGENT_DIR`, `PI_WEB_AGENT_SESSION_DIR`, and `agent.dir` are deprecated aliases of `PI_CODING_AGENT_DIR` / `PI_CODING_AGENT_SESSION_DIR`. Deprecated inputs still work in this release but show a non-dismissable UI warning and will be removed in a future release — rename the environment variables and delete `agent.*` from your PI WEB config now.
- **Restart the session daemon after upgrading** on every machine: the machine status indicators, the new subsessions default, and the Pi runtime changes only take effect with a session-daemon restart.
- **Tracked subsessions are now enabled by default:** agents receive the `spawn_subsession` / `list_subsessions` / `check_subsession` / `read_subsession` / `yield_to_subsessions` tools out of the box. Set `subsessions: false` or `PI_WEB_SUBSESSIONS=0` to opt out.

### Patch Changes

- 676815f: Keep `PI_CODING_AGENT_SESSION_DIR` visible to agent processes: when a deployment overrides the session storage directory, `pi` CLIs started from sessions, terminals, and subsessions now use the same session store as the session daemon instead of silently falling back to the default store.
- 180d71a: Send a provider login prompt or selection only once: pressing Enter again, or choosing another option, while the previous response is still being sent no longer submits a duplicate response that could lose the race and report an expired login request. Cancelling the login stays available while a response is in flight.
- 4471e80: Add semantic colors to session-tree kind badges so conversation entry types are easier to distinguish.
- d388375: Keep the session selection toolbar compact by showing the selected count in the clear action and right-aligning bulk session actions.
- 71f0eab: Allow subscription (OAuth) login and logout for federated remote machines from the gateway web UI. Provider discovery, login flows, and credential removal stay bound to the machine where the operation began, even if the selected machine changes while a request is pending. Older pending provider lookups cannot replace or close a newer login/logout dialog or flow. The dialog explains that the provider's redirect page will not load in your browser so you can paste the full redirect URL back to complete the login.
- 42ee6ed: Fix workspace (worktree) removal failing immediately with "Failed to start workspace removal: HTTP request cancelled". A request carrying a body is no longer mistaken for a disconnected client after its body has been read.
- 2dc27b7: Keep error messages readable. The error banner now stays until you dismiss it with its new dismiss button, another message replaces it, or the action that raised it clears it, instead of being wiped by an unrelated background refresh.
- 109ea72: Make the working, terminal, and unread indicators in the machine, project, and workspace lists reliable. Each machine's session daemon now decides which projects and workspaces a running session or terminal belongs to and publishes one status snapshot for the whole machine, so the browser shows the same state everywhere instead of matching directories on its own. Indicators for a machine appear once that machine runs a PI WEB version with this change and its session daemon has been restarted.
- 327df80: Give the web UI's custom overlay dialogs (authentication, settings, session cleanup, command picker, action palette, project/machine dialogs, and the session tree navigator) a shared modal surface: dialogs now take focus when opened, Escape and backdrop presses close them consistently, Tab focus stays trapped inside the dialog, and focus returns to the element that was focused before the dialog opened—even when stacked dialogs close out of order. Global application shortcuts pause while a dialog is open. The authentication dialog also supports ArrowUp/ArrowDown/Enter navigation through its option lists, matching the action palette. In the session tree navigator's second step (continuing or forking from a selected entry), a backdrop press now steps back to the tree — matching Escape — instead of closing the dialog outright.
- d8253a0: Upgrade the bundled Pi coding agent to 0.84.1 and require Pi Coding Agent `>=0.84.0`, so update Pi before updating PI WEB. Pi 0.84 makes provider logins, logouts, and catalog refreshes local-only and cancellable by default, so PI WEB no longer forces offline mode while creating its shared model runtime; bounded network catalog refreshes remain confined to the background refresher.
- 0085967: Always run sessions on the bundled Pi runtime and resolve Pi's agent state directory from Pi's own environment variables. **Breaking configuration change:** the `agent.command` config key and the `PI_WEB_AGENT_COMMAND` environment variable no longer do anything (they never replaced the embedded runtime), and `PI_WEB_AGENT_DIR`, `PI_WEB_AGENT_SESSION_DIR`, and the `agent.dir` config key are now deprecated aliases for `PI_CODING_AGENT_DIR` and `PI_CODING_AGENT_SESSION_DIR`. Deprecated inputs are still honored for this release and surface a non-dismissable warning in the UI that names each input and its replacement and clears once you remove them; support will be removed in a future release. Migrate by renaming the environment variables to their `PI_CODING_AGENT_*` equivalents and deleting `agent.*` from your PI WEB config. `pi-web doctor` and the status/update flow now probe the `pi` command on `PATH` directly, and the session daemon exports the resolved state directory to everything it starts, so terminals, the bash tool, and agent-started `pi` processes all use the same directory as your sessions.

  Starting a second PI WEB instance against state owned by a live instance now fails loudly at startup with an actionable error naming the owner and the distinct `PI_WEB_DATA_DIR` / `PI_WEB_SESSIOND_SOCKET` / ports to set, instead of silently sharing state. Sessions carry `PI_WEB_SESSION=1` and receive environment facts explaining they run nested inside PI WEB, including the precautions for running another instance and for restarting services (web before sessiond); agent-spawned processes now inherit the daemon's `PI_WEB_*` environment, and the startup environment scrub removes only `NODE_ENV` and `PORT`.

  Restart the session daemon after upgrading.

- a625a43: Add safe inline workspace file previews for images, HTML, PDF, and rendered Markdown, plus attachment downloads for other files. Text-based formats (HTML, Markdown, and SVG) open as raw source and offer a Raw/Preview control; the chosen mode is remembered on this device, carries across files, and travels in the URL so shared links and browser Back/Forward restore the recorded view.
- fbe6cf9: Add a two-step session tree flow that first selects a history entry, then either continues from it in the same session or forks it into a separate session while leaving the original unchanged. Forking works for local and connected machines; user messages fork from before the entry and restore their text, when present, as the new session draft.
- 568c205: Keep cached session-list rows consistent with the transcript files they describe. When a session file has changed, its row is now rebuilt from a complete pass over that file instead of folding only the newly appended lines onto state kept from an earlier pass, so a row can no longer keep showing details that were overwritten earlier in the file. Unchanged files are still not re-read at all, and message bodies that cannot affect a row are still skipped without being decoded or parsed. This has a cost worth stating plainly: since 1.202608.0 a changed file was re-read only from its previous end, so refreshing a workspace while one of its sessions is actively being written now re-reads that whole transcript rather than just its new tail.
- c9aee67: Tracked subsessions now always run in the working directory of the session that spawned them, so a tracked child always appears in its parent's session tree instead of possibly landing in a workspace where you would not see it. `spawn_subsession` no longer takes a `cwd` parameter, and a request to start a tracked child in a different directory is refused with an explanatory error rather than quietly started somewhere else. To get work done in another workspace, either tell the child to work there, or use `spawn_session`, which can still start an independent session in any project workspace.
- bc4cad9: Enable tracked subsessions by default. Agents now receive the `spawn_subsession`, `list_subsessions`, `check_subsession`, `read_subsession`, and `yield_to_subsessions` tools out of the box; set the `subsessions` config key or the `PI_WEB_SUBSESSIONS` environment variable to `false` to opt out. Tracked subsessions still require `spawnSessions` (also on by default). Restart the session daemon after upgrading for the new default to apply.
- 989439a: Add trusted server-backed workspace provider plugins. Bundled Git now uses the same public lifecycle, claim, JSON backend, removal, federation, and diagnostics contracts available to installed third-party providers; PI WEB ships no replacement integration. Manage desired state per selected machine, and recover offline with `pi-web plugins disable` or `pi-web plugins safe-start ...` (`serverPlugins.safeStart`, including `bundled-only` and `none`).

  Machine federation breaks across versions in both upgrade orders, so upgrade gateways and remote machines together. The workspace listing route now answers with a provider resolution object instead of a workspace array, so workspaces do not load at all across a version mismatch: an older gateway cannot open any project on an updated machine, and an updated gateway cannot open any project on an older machine. The machine still reports online and its settings, files, terminals, and sessions still load, so the failure appears only once a project is selected. Workspace deletion also requires a host-issued confirmation from the same release, older gateways can no longer read Git status/diff from updated machines because the legacy core Git routes are gone, and newer gateways withhold all remote plugin contributions from older targets that lack the versioned lifecycle contract. After upgrading each target, manually restart `pi-web-sessiond.service`, then reload the browser; a web/API restart alone is insufficient. Restarting sessiond may interrupt active sessions/runtime ownership.

  Adopt browser plugin API v2 while keeping the server plugin API on v1. Browser entries must set `apiVersion: 2`; v1 entries are rejected without a compatibility shim. Activation now exposes stable source `pluginId` separately from host-unique `runtimePluginId`. Remove the deprecated browser-v1 aliases: use `refreshWorkspacePanels()` with `onInvalidate()`, use the provider-authored `workspace.label` for generic presentation, and read provider details from `workspace.provider.metadata` instead of `isGitRepo`, `isGitWorktree`, or top-level `workspace.branch`.

  Make the two supported type-only package exports self-contained for strict external TypeScript consumers and remove the former `plugin-api/unstable` path. Browser packages must declare a safe `browserRoot` and canonical relative module paths; only files inside the root are served, with both `.js` and `.mjs` receiving executable JavaScript MIME types. Ship a standalone dual-entry workspace-provider example and updated migration, identity, metadata, signal, removal, asset-boundary, and packaging guidance.

- f24b9a8: Session trees now cover only the workspace you are viewing. Opening a workspace's session list no longer reads session files from your other worktrees, so listing stays fast no matter how many sibling worktrees exist or how busy they are. Three things go away with it: a session's row no longer counts child sessions started in other workspaces, a session whose parent lives in another workspace no longer names that workspace, and it no longer offers "Go to parent session". Such a session now appears as an ordinary top-level row with a dimmed `↳` marker (hover text: "Parent session is not available in this workspace"). Parents and children in the same workspace are untouched — they still nest, indent, and detach exactly as before.

## 1.202608.0

> [!WARNING] > **Breaking change:** Compatibility with older PI WEB runtimes has been removed. Upgrade every remote machine first, then the gateway, so every machine and the gateway run `1.202608.0` together. This release also requires Pi Coding Agent 0.83.0 or newer.

### Patch Changes

- f716f65: Keep the session daemon's own runtime environment out of agent processes: agent shells, terminals, and spawned sessions no longer inherit keys such as `NODE_ENV=production` or `PI_WEB_DATA_DIR`, so commands like `npm install` behave normally inside sessions and a second PI WEB instance started from a session no longer picks up the live daemon's data directory or socket.
- c09b67d: Show the thinking level in assistant chat bubble metadata next to the model and timestamp, for both history and live messages. Bubbles from turns with thinking off stay unchanged.
- 8163d08: Drop all backwards-compatibility gates for older PI WEB runtimes. This release is incompatible with older components: upgrade every remote machine first, then the gateway, so all machines and the gateway run the new version together.

  Also fixes the session daemon staleness check: a session daemon running an older version than the installed package is now correctly reported as stale, so the restart reminder fires as intended.

- b9d3634: Speed up session listings and opening persisted sessions in projects with large session histories. The session daemon no longer parses every session transcript on each request: listings use a lightweight summary scan with an incremental cache that only re-reads newly appended transcript data, and opening a session no longer triggers redundant full-workspace scans.
- 233fd90: Navigation panel sections now share the panel height equally: collapsing a section (such as Projects) distributes its space to all remaining expanded sections instead of only the session list growing.
- ff7a06e: Show nested relay documents in the Relays workspace panel. Folders in a relay packet now appear as chips in the document strip and expand inline (expanding one collapses its siblings); collapsing the folder that holds the open document keeps the selection and highlights the folder. Very deep or large relay trees are listed partially, with a notice.
- Update HTTP server dependencies to patched releases that prevent static-route authorization and path-traversal guard bypasses, request-validation host confusion, and denial-of-service vectors.
- 4bf2be9: Respect the Pi agent profile's `httpIdleTimeoutMs` in the session daemon so long model responses (e.g. slow local vLLM backends) no longer fail with "Model response failed: terminated" at the built-in 5-minute HTTP idle timeout; `0` disables the timeout. Restart pi-web-sessiond after changing the setting.
- c2b7cce: Sessions started via `spawn_session` and `spawn_subsession` now inherit the spawning session's thinking level instead of falling back to the pi default, clamped to the child model's capabilities.
- 5f4d813: Let agents pick a model when delegating work: `spawn_session` and `spawn_subsession` accept an optional `model` parameter as an exact `provider/model-id` (an unknown value is rejected; omitting it keeps the inherited model). In the chat composer, typing `#` opens a model completion menu that inserts a `#provider/model-id` reference into the draft, which agents forward as that parameter.
- 7103bfc: Streamline the session list bulk-selection toolbar: the Select visible / Clear visible / Clear buttons are now a single toggle that offers "Select visible" when nothing is selected and "Clear selected" otherwise, and the redundant Done button is gone — selection mode closes from the same ☑ heading button that opened it. "Archive selected" and "Delete selected" are shortened to "Archive" and "Delete". The slimmer toolbar no longer wraps to two lines on narrow sidebars.
- 9ef2649: Upgrade the bundled Pi coding agent to 0.83.0, bringing credential export commands, headless OpenRouter sign-in, Claude Opus 5 on GitHub Copilot, and upstream session and provider fixes. The supported Pi version range is now open-ended (`>=0.83.0`, no upper bound), so you can run newer Pi releases as they come out without waiting for a PI WEB update.
- f927f5d: Run a repo-provided `.pi-web/hooks/worktree-pre-remove` hook before deleting a workspace worktree. When the hook exists and is executable, it runs with the target worktree path before `git worktree remove`; a non-zero exit blocks the removal. See the config reference for the hook contract.

## 1.202607.3

### Patch Changes

- 9191f59: Add an `ask_user` session tool that lets agents post structured question sets as one chat-native browser form. The form uses the transcript's single scroll area, keeps its header visible, and always gives every question a Custom free-text answer with mobile-safe text sizing. Agents end their run while the form waits; users can submit full or partial answers, unanswered questions are reported explicitly, sending an ordinary chat message voids the open form, pending forms survive browser and web/API reconnects, and closed forms remain readable in the transcript. Disable the tool from **Settings → Session daemon**, with `askUser: false`, or with `PI_WEB_ASK_USER=false`.
- 111db63: Let chat markdown tables keep their natural width and scroll horizontally instead of being squeezed into the chat column, making them readable on mobile.
- 5759201: Support Pi extension dialogs in the browser: `ctx.ui.confirm()`, `ctx.ui.select()`, and `ctx.ui.input()` now render as cards inline in the session transcript and resolve with the user's actual answer — including dialogs opened from `session_start` hooks while the session is still starting and from in-flight `tool_call` hooks, which previously resolved `false` immediately despite `hasUI === true`. Answers travel over a dedicated session-daemon channel rather than the prompt queue, so a dialog parked inside a `tool_call` hook cannot deadlock the run. Open dialogs survive browser reloads, the first answer wins across browser tabs, and unanswered dialogs settle safely on run abort, runtime replacement, or timeout. Adds the `extensionDialogsTimeoutMs` config key (default 5 minutes, `0` waits forever) as the unattended-dialog safety valve; dialog support is always on. Other `ExtensionUIContext` surfaces (widgets, status, editor, `custom`) remain unimplemented.
- 8517800: Turn the bundled Info plugin panel into an always-available PI WEB status view: it now shows the running and installed versions, installation kind and path, release state, per-service health, and machine and workspace details from host-provided status, plus a "Copy PI WEB Diagnostics" action that copies a plain-text summary for bug reports.
- 531ccf7: Let an already-known provider extension refresh its own model list after daemon startup. Previously every provider registration made after the global bootstrap was ignored, so a provider that fetched an updated model catalog on session start never had those models appear. A registration is now applied when it matches the provider's recorded startup configuration in every respect except the model list; anything else — a new provider, a changed provider base URL, API key, API type, headers, or auth surface, a native provider registration, or an unregistration — is still ignored to keep project-level provider configuration from leaking between workspaces. Documented the refreshed policy under Pi extension provider baseline in the configuration reference.
- ce4b469: Add action-palette commands for selecting a session's model and thinking level, with support for assigning custom shortcuts in Settings.
- 69b125b: Show cross-workspace session relationships in the session list. A session whose parent lives in another worktree now names that parent's workspace or branch instead of only reporting an unavailable parent, and offers a "Go to parent session" action that switches to the owning workspace and selects the parent. A session with children in other workspaces of the same project now shows how many, so a parent no longer looks childless when its children are not nested beneath it.
- d19fca4: Add `files.listFiles(path)` to the stable plugin API so workspace panel and label plugins can list workspace directory entries on local and federated machines.
- 8517800: Add `state.selectedMachine` to the stable plugin runtime state so plugin actions and other runtime callbacks can read the selected machine's identity, not just workspace panel contexts.
- 87c0998: Add a built-in Relays plugin: a read-only workspace tab (and **Open Workspace Relays** action) that browses `.pi-web/relays/` packets, with a most-recent relay picker, ordered document tabs, sanitized markdown rendering, and truncation notices.
- c3aeef2: Keep the relays panel document tab strip's horizontal scroll position when switching documents, instead of jumping back to the left edge on every tab click.
- 5c3461d: Remove the legacy session archive migration from session daemon startup. Each `PI_WEB_DATA_DIR` data directory is independent: pointing PI WEB at a new data directory starts there with empty registries and no session archives.

  You are only affected if you have session archives created before July 2026 in the default `~/.pi-web` data directory and you newly set a custom `PI_WEB_DATA_DIR`. To carry those archives over, stop PI WEB, then copy `archived-sessions.json` and the `archived-sessions/` directory from the old data directory into the new one.

- 76f292c: Stop the session and workspace lists from re-scrolling to the selected row on live data refreshes, such as message-count updates while a session streams or workspace topology refreshes. The lists now scroll the selection into view only when the selection moves to a different row, an archived session is revealed, a restored session moves back to the current section, or a collapsed section expands.
- 49e7c39: Say what a slow session start is waiting on. While a session is being created or opened, the activity line now names the current startup step — starting the Pi session, or loading session extensions — and adds a note when provider model lists happen to be refreshing at the same time. When nothing can be attributed, the previous generic wording is kept rather than guessing a cause.
- 8af637b: Give every navigation row a single activity indicator that also carries unread state. When sessions beneath a workspace, project, or machine row have unread completions, the row's indicator becomes a static accent ring around the activity dot — or a filled accent dot while idle — instead of a separate dot next to the name. Session rows now surface unread state even while busy or sending, and the "N unread" header and mobile Sessions badge count busy unread sessions too.
- 8af637b: Add "Mark as read" actions for unread sessions: a per-session item in the session row ⋯ menu (shown only for unread sessions) and a bulk "Mark read" button in the multi-select bar that marks every unread selected session as read.
- 4a51503: Add copy buttons to the workspace menu details so the workspace path and branch can be copied to the clipboard with one click, matching the copy affordances already available in chats.
- 8a24a7c: Pick up git worktrees created or removed outside PI WEB without any user action. The selected project's workspace list is re-read whenever the browser tab regains focus or becomes visible, on local and remote machines, keeping the current workspace, session, and scroll position untouched. Worktrees whose checkout directory no longer exists are hidden instead of being offered as selectable workspaces.

## 1.202607.2

### Patch Changes

- b48b147: Allow npm 12 global installs and updates to run node-pty's required native-module installation scripts, and diagnose blocked native modules before installing services.
- ed9c2f6: Fix multi-minute stalls when opening the model selector, starting sessions, or using the auth dialogs. Provider model catalogs are no longer fetched on request paths: the session daemon now refreshes them in the background on a bounded schedule — shortly after startup and hourly, plus immediately after a provider login or logout — with a per-run timeout and a single retry, keeping the stored catalogs when a provider fails. Setting `PI_WEB_OFFLINE` or `PI_OFFLINE` disables these background refreshes entirely. See the configuration reference for details.
- 4ca4a1d: Add a hierarchical `/tree` navigator for switching conversation branches in place while retaining abandoned branches, with optional branch summaries. Compact branch indentation keeps the tree usable across mobile and desktop, and the preselected no-summary choice navigates immediately.
- b85e1b9: Show project activity indicators for active sessions and terminals in external Git worktrees before the project is opened.
- a77c83b: Clarify agent instructions so independent sessions are created only when explicitly requested and tracked subsessions remain part of the current task.
- 115d74e: Keep session unread indicators and counts synchronized across browser clients and daemon restarts, and clear them when the completed chat is viewed. Tracked sub-sessions remain excluded from unread counts.
- 8a5aaf9: Add a List/Tree toggle to the Git panel's changed-file list. Tree view groups changes by directory and opens fully collapsed, with a one-click expand-all/collapse-all control, and the chosen view is remembered across sessions.
- dd435cb: Expand a changed submodule in the Git panel to see the work inside it. Tree view nests the submodule's own modified and untracked files (keeping their folder structure) and list view flattens them into one group, with a moved commit pointer shown as `<old> → <new>` when it changed. Selecting any inner file shows its real diff instead of the bare `Subproject commit` line.
- 2429113: Build an immutable provider baseline at session-daemon startup. Globally installed Pi extensions can register both config-form and native providers during startup bootstrap; every later Pi extension registration or unregistration—including global replay, project same-ID replacement, lifecycle callbacks, and `/reload`—is ignored. PI WEB browser plugins are a separate browser-only system and are unaffected. Non-provider Pi extension features still work, and ignored calls are de-duplicated in session-daemon logs by operation/provider ID without logging provider configuration or credentials or creating session warnings/notifications.

  After updating PI WEB, or after installing, removing, or updating a globally installed Pi extension that registers providers, manually restart `pi-web-sessiond.service` (`systemctl --user restart pi-web-sessiond`). Restarting only the web/API service and running `/reload` do not rebuild the provider baseline.

- a884773: Keep PI WEB-managed sessions running when extensions use `ctx.ui.theme`, preserving formatted output as readable plain text.
- 503c2c7: Show extension notifications in a compact, dismissible tray for the selected chat, with reconnect recovery and per-chat collapse state.
- 2c777b4: Let users minimise session warnings with an accessible status-bar count that remains available as an expand/collapse toggle, an in-pane minimise chevron on the expanded warnings pane, per-session remembered state, and SVG warning icons.
- 9285448: Require Pi Coding Agent `>=0.82.1 <0.83`. PI WEB no longer supports Pi 0.81 and earlier, so update Pi before updating PI WEB. On Pi 0.82 provider model catalogs revalidate with the server instead of downloading in full when nothing changed, and newly published catalog updates are no longer suppressed for a while after a fresh install.

## 1.202607.1

### Patch Changes

- 73ac24c: Set `PI_WEB_TERMINAL=1` in PI WEB terminal shells.
- 67f673b: Keep auth interactions bound to their originating machine and cancel flows created after their browser start operation becomes stale, preventing secrets from reaching the wrong remote or abandoned provider resources from surviving a closed dialog.
- a1f749c: Add a capability-aware Clear queue action that removes queued session messages, including prompts held during compaction, without stopping active work.
- dde48b3: Validate install and doctor service requirements in the real systemd or launchd manager context before changing native services, with plan-specific PATH guidance and safe probe cleanup. Thanks to @blain3white for the original report, reproduction, and root-cause analysis.
- f539193: Restore session-daemon startup and authentication on supported Pi `>=0.80.8 <0.81` releases by migrating model and credential handling to `ModelRuntime`. Provider discovery now reloads model configuration and reports only complete usable credentials. Login options follow each provider's executable API-key and OAuth capabilities: multi-step API-key setup is supported, legacy one-secret clients fail safely before storing malformed credentials, and OAuth prompts retain their input, selection, and device-code semantics. A committed login remains successful through late cancellation or notification failures. Failed realtime delivery now closes only the affected socket so its browser can reconnect while healthy peers keep receiving events. PI WEB now requires Node.js `>=22.19.0`.
- d72b14f: Add a **Check for PI WEB Updates** action that bypasses cached release data and refreshes update status for the selected local or federated machine.
- 75e2377: Add selectable Pi-compatible agent profiles and companion CLIs for isolated auth, models, settings, sessions, Pi packages, plugins, diagnostics, and safe update commands. Settings shows when a session-daemon restart is required, and mixed-version remote saves fail instead of reporting false success. The embedded runtime remains the bundled Pi SDK.
- ec0ca13: Store session archive metadata and archived session files under `PI_WEB_DATA_DIR` when configured, and automatically migrate a legacy archive on the first eligible session-daemon startup after upgrading.

  Migration runs only when `PI_WEB_DATA_DIR` explicitly selects a different root, the legacy index and every referenced file form a complete valid archive, and the destination archive is pristine. PI WEB copies and verifies files across filesystem boundaries, rewrites their `archivePath` values, atomically commits the destination index, and only then removes legacy archive state. Ambiguous, invalid, partial, or coexisting layouts are left untouched instead of being merged or overwritten; active Pi session files are never moved.

- 2b1507b: Load login shell profiles in new and continued interactive terminals so PATH-managed commands are available.
- 15d25d8: Omit oversized tracked-subsession output from parent completion notices, directing the parent to retrieve the full result with `check_subsession` instead of duplicating a truncated preview in context.
- a493949: Support root and nested reverse-proxy deployments with one published client, including scoped PWA assets, WebSockets, and local or federated plugins.
- 21c58fe: Serve PI WEB plugin SVG assets with a browser-compatible content type and clarify module-relative asset packaging.
- d72a001: Show notifications emitted by Pi extension slash commands in the web chat.
- f181c47: Keep tool-result images visible in clearly labeled standard chat cards outside collapsed event groups while retaining technical execution details and final message metadata.
- 2b17145: Stream in-flight assistant replies immediately when opening or reconnecting to a session mid-turn. The chat now seeds the partial message (text, thinking, and in-progress tool calls) and continues streaming live updates on top of it, replacing the blocking "Catching up…" placeholder and the end-of-turn transcript reload. Sessions still open normally against remote machines or session daemons that predate this feature: the snapshot is fetched as a progressive enhancement and its absence no longer blocks the transcript.
- aedcbf8: Surface live session startup warnings in the web UI. A pinned banner at the top of the session view now shows resource and runtime diagnostics (skills, prompts, themes, and extension load errors) plus the Anthropic subscription-auth billing notice, recomputed from the current runtime so they stay accurate across browser reloads. The Anthropic billing notice can be dismissed, which durably suppresses it through the underlying agent's own warning setting.
- d5154df: Add explicit tracked-subsession yielding with no-poll wake-up guidance, remaining-child status, and clear boundaries around child output.
- 6cd666f: Let chat images open in a full-size modal viewer on click or keyboard activation, with backdrop and Escape to dismiss, a touch-friendly close button, and safe-area handling so the viewer clears device notches.

## 1.202607.0

### Patch Changes

- d165d69: Make archive and delete actions reliable for large multi-session selections.
- d6cfffd: Allow chat copy buttons to work from HTTP private-network addresses by falling back when the browser Clipboard API is unavailable.
- a660ba8: Keep delegation tools available in human-created and independently spawned sessions, remove them from tracked child sessions, and guide parents to wait for required children at join points without polling.
- 256db33: Keep npm release builds working across platforms and exclude internal test-support modules from published packages.
- 338faf4: Speed up chat loading, session resume, and long-conversation rendering while reducing browser response sizes.
- ad62853: Show complete file paths and commands in tool headers and expanded details, with horizontal scrolling for long tool targets and results.
- a874798: Make spawned and tracked subsessions inherit the dispatching session's current model instead of falling back to the last globally selected model.
- eb17276: Preserve archive and archived-session delete actions for older federated PI WEB machines that do not yet advertise session persistence or delete capabilities.
- 8ade238: Manage Pi packages from Settings on the selected local or federated PI WEB machine, with install, update, and removal flows that respect each machine's advertised capabilities.
- 2009e6a: Keep the chat prompt stable during streaming so mobile touch gestures, including iOS paste and edit callouts, are not interrupted.
- 7063c2c: Prevent iOS Safari from zooming into small text inputs across the web UI.
- 386c67e: Require Pi 0.80 or newer and use its stable streaming API for session-name generation.
- 32907bb: Support Pi's `max` thinking level and refresh shipped runtime dependencies.
- 10efb7f: Name Relay handoff sessions consistently from their relay name and leg number.
- 256db33: Improve file suggestions by waiting for all Git probes before deciding whether to scan the wider workspace.
- 0b17b9d: Promote the Updates tab to stable by removing its beta label while keeping update message counts visible.
- 64b2b32: Edit machine-scoped PI WEB settings on the selected machine—including session daemon tools, plugin enablement, path access, and upload defaults—while keeping gateway/browser-only settings local and disabling unsupported remote forms.
- d2e10cd: Show generated suffixes for unnamed sessions so multiple new empty chats are easier to distinguish.
- 889672f: Add `/reload` for PI WEB sessions so newly installed Pi package resources can be loaded without restarting the session daemon, with separate guidance for browser plugin reloads.
- 2665d1e: Open new chats immediately—including on mobile—queue sends until their backend sessions are ready, and keep concurrent starts and archive/delete/reload actions aligned with server persistence.
- b61a9c0: Standardize Settings panels so descriptions, notices, and controls render in a consistent order.
- abcf44b: Show complete message dates and model identifiers in a consistent label, wrapping expanded metadata without changing message-header height.
- 02f34c4: Add a terminal copy mode with a touch-selectable, color-preserving output snapshot and a Copy all action for mobile browsers.

## 1.202606.7

### Patch Changes

- b17faeb: Improve chat, prompt, and session text rendering for RTL and mixed-direction content.
- 7e812aa: Allow chat composer attachments to save and mention general files while preserving native inline image delivery for supported image-only batches.
- 47c9b66: Fix `pi-web doctor` "can find npm/pi" checks on fish. The `--version` check
  wrapped the version command in a POSIX subshell `(cmd --version 2>&1 || true)`,
  which fish parses as a command substitution in command position and rejects
  (`command substitutions not allowed in command position`), producing a false
  negative. Emit fish's `begin; ...; end` grouping when the service shell is fish.
- b14205e: Highlight within-line changes in the Git diff viewer.
- cb13af4: Add a manual sessions cleanup flow that previews and confirms archiving idle sessions and deleting old archived sessions, with per-project selection and capability guidance for unsupported machines. Actions can now expose disabled reasons so unavailable remote-machine actions stay visible with an explanation.
- e46d9ec: Add manual Files panel uploads with direct drag/drop, an options flow from the Upload button, safe non-overwrite defaults, visible per-file progress/error reporting with clear failed/cancelled terminal states, and project-local default destinations.
- 32ea809: Add a Keyboard shortcuts setting for choosing whether Enter sends chat messages or inserts new lines in this browser, with Shift+Enter performing the opposite action when supported, while preserving the desktop-vs-mobile default (desktop Enter sends; mobile/coarse/narrow Enter inserts a new line).
- a99696b: Persist tracked subsession links in session history so parents can list, check, and read child sessions after the session daemon restarts, and reopened children can resume parent notifications.
- 27a3b2b: Add workspace file mutation (`files.writeFile`, `files.deleteFile`, `files.moveFile`) and prompt editor (`prompt.insertText`, `prompt.getText`, `prompt.getSelection`) APIs to the plugin system. File mutations work for local and federated machines, enforce workspace path safety, and auto-refresh the File Explorer.
- 9980027: Expose the plugin prompt editor helper in workspace panel contexts so panel interactions can insert text into the current prompt.

## 1.202606.6

### Patch Changes

- c479a0d: Fix the session daemon startup when PI WEB runs with compatible Pi packages that moved legacy provider registry exports to the Pi AI compatibility entrypoint.

## 1.202606.5

### Patch Changes

- c2e2a29: Add a dedicated PI WEB configuration reference covering config-file precedence, project-local config, external path access allowlists, session daemon tools, plugins, shortcuts, upload limits, and environment variables. Custom `pi-web install --config` paths are now passed to the session daemon service as well as the web service, and the session daemon now honors config-file `maxUploadBytes` values.
- 4f4c6fa: Fix remote session reloads so they proxy through the web/API instead of returning the app shell as JSON.
- 62c2234: Prevent live skill-loading cards from duplicating when the finalized transcript groups multiple skill reads.
- 27bc924: Persist the Settings → Session daemon tracked subsessions toggle so it remains enabled after restart.
- d931101: Fix dead-key/IME input in the terminal (e.g. typing `~` on a Swedish keyboard). The character previously stuck in the top-left corner and was never sent to the shell. The terminal panel now includes the xterm composition-view styles and no longer forces the helper textarea's position with `!important`, so dead-key composition is placed at the cursor and committed correctly.
- 6933d3a: Keep mobile navigation on the selected session when remote workspace loading finishes out of order.
- 2bb6e48: Normalize allowed external path suggestions on Windows so configured absolute paths use platform separators consistently.
- 9cc20d6: Allow configured external filesystem roots to be listed, read, configured from the global settings UI, and completed from absolute `@` path suggestions while keeping absolute paths denied by default, advertise workspace-scoped file suggestion support as a remote-machine capability, and use `fzf` when available to improve file/path completion filtering.
- 355ebe8: Add tracked subsessions (beta, off by default): agents can spawn child sessions they stay attached to. The new `spawn_subsession` tool starts a child session linked to its parent (recorded in the session tree), notifies the parent when the child stops working, and lets the parent inspect children via `list_subsessions`, `check_subsession` (a quick glance at a child's status and latest output), and `read_subsession` (read through a child's transcript with role/content filters, full-content substring search, optional per-value `maxChars` truncation that flags clipped parts, and pagination). The completion notice is delivered as a system-authored message (not attributed to the human), and still wakes an idle parent while queueing behind any in-flight work. Unlike the fire-and-forget `spawn_session`, subsessions are observable by their spawner.

  The capability is gated behind a beta flag so it can ship without being exposed in releases: enable it with the `PI_WEB_SUBSESSIONS` env var, the `subsessions` config key, or the "Allow agents to start tracked subsessions" toggle in Settings → Session daemon. It also requires `spawnSessions` to be enabled. Requires a manual session daemon restart to take effect.

## 1.202606.4

### Patch Changes

- 53b00c4: Show a per-session sending indicator while messages with image attachments are uploading. Previously the composer cleared instantly while the upload, server-side image resizing, and first-session open happened in the background, so it looked like nothing was happening. The chat activity dock now shows "Sending your message…" for the originating session (including the folder-mode upload step), and that session shows the activity dot in the session list so progress is visible even after switching away. The indicator is scoped per session, so it no longer leaks onto other sessions or machines, and the upload itself continues in the background regardless of navigation.
- cfb7493: Improve user/assistant message distinction in the dark theme. Previously the user and assistant message backgrounds were nearly identical (contrast ratio ~1.06), making it hard to tell speakers apart. The dark theme's user-message background was lightened and decoupled from the generic hover color, and the user border brightened, so user turns stand out clearly.
- dd23b3e: Fix a duplicate session appearing in the list when starting a new session. The `session.created` broadcast (added with the spawn_session tool) could race ahead of the start request's HTTP response in the same tab, leaving two badges with the same id — one with archive/reload actions and one with delete. The optimistic insert now replaces any entry the broadcast added, so the locally cached session (with its delete action and draft support) always wins.
- 3930505: Fix the "Catching up…" badge sometimes staying visible after a session goes idle. The stream catch-up mode was tracked by two fields that could drift — a private guard and the public badge flag — and the socket reconnect path updated one without the other, so the terminating idle status no longer cleared the badge. Both facets now route through a single source of truth, and any idle status for the selected session reliably dismisses the badge.
- 411e61a: Declutter the chat composer bar with icon-based actions. The Send, Queue, Steer, and Stop buttons are now compact icons, the Attach button moved into the message box, and the thinking level is shown as a small gauge whose bars reflect the levels available for the current model. This leaves more room on narrow/mobile layouts while keeping the model selector readable. All controls retain accessible labels and tooltips. Thinking levels are now sourced from pi directly, so an unfamiliar level from a newer pi version is still selectable and displayed gracefully instead of causing an error.
- d17050e: Add image attachments to the chat composer. You can now paste (Ctrl/Cmd+V), drag-and-drop, or use the new Attach button to add PNG, JPEG, GIF, and WebP images to a message, with thumbnail previews and multi-image support. Attachments are delivered to the session using pi's native image format (images are auto-resized to pi's inline limits for full compatibility), and image content now renders inline in the transcript. A per-message delivery toggle also lets you instead save attachments into the workspace `.pi-web/attachments` folder and reference them so the agent reads them with its own tools. The accepted HTTP upload size is now configurable via `PI_WEB_MAX_UPLOAD_BYTES` or the `maxUploadBytes` config value.
- 3c6b4a4: Run the suggested Linux restart commands inside a detached transient systemd user service (`systemd-run --user`) instead of directly. The restart now completes even when the launching PI WEB terminal is killed by restarting the session daemon, and its output can be inspected with `journalctl --user -u pi-web-restart`.
- 61f0b79: Move reload to the end of the session action menu.
- 82db15f: Add a **Reload** action to the session three-dot menu that re-reads the session from disk. The session daemon keeps an in-memory `SessionManager` per session and never re-reads the session file, so when the same session is also driven by another process (for example the `pi` CLI), new on-disk entries were invisible to the web UI and the tail of the conversation appeared truncated. Reloading closes the active session, re-opens it from disk, discards the cached transcript, and re-fetches the history.

  Reload is also available from the command palette as **Reload Session**, so it can be triggered from the keyboard and assigned a custom shortcut. Reload refuses to run while the session has work in progress and on archived (read-only) sessions, and is gated behind a new `sessions.reload` runtime capability so it only appears for machines whose Pi-Web runtime supports it (both the menu item and the palette action are disabled otherwise).

  Note: this changes a session daemon code path, so `pi-web-sessiond.service` must be restarted manually for the server side of this change to take effect.

- 95c1512: Let agents start new sessions with a `spawn_session` tool. An agent can dispatch a fresh, independent session with an initial prompt — useful for ralph-style loops (an agent kicks off the next iteration when done) and for chaining long plans across sessions. Spawned sessions are normal sessions a human can open and interact with, and they now appear in the session list the moment they are created (in the matching workspace) without a manual reload.

  To keep every spawned session visible and controllable, an agent may only spawn into a workspace — any worktree, including one it just created — of the same registered project as the spawning session. The capability is on by default and can be toggled under Settings → Session daemon (or via the `spawnSessions` config key / `PI_WEB_SPAWN_SESSIONS` environment variable); changes take effect after the session daemon restarts.

  Note: this adds a session daemon code path, so `pi-web-sessiond.service` must be restarted manually for the server side of this change to take effect.

- 3c6b4a4: Make the Updates panel actionable: every suggested command now has both a Copy and a Run button (Run executes it in a workspace terminal), a single recommended all-in-one command is shown at the top so users do not have to choose, and the remaining commands are grouped as clearly optional additional commands.

## 1.202606.3

### Patch Changes

- c0d1222: Fix sessions outside the server's launch directory being invisible: listing returned no sessions and opening them failed with 404 "Session not found", leaving the model picker empty. Working directories are now normalized at the API boundary and when reading stored session data, so path differences (trailing slashes, redundant segments, and Windows backslash vs forward-slash forms) no longer hide live or archived sessions. Requests with a relative `cwd` are now rejected with a 400 error instead of being resolved against the server's own working directory. Requires Pi coding agent SDK 0.78.0 or newer.
- 38cf334: Restart the web/UI services before the session daemon in the suggested "Restart all" command and `pi-web restart`, so running the command from a PI WEB terminal still restarts the UI even though restarting the session daemon kills the terminal.

## 1.202606.2

### Patch Changes

- 824b7a0: Initialize Pi extensions for web-managed sessions so `session_start` handlers, extension resources, and startup-dependent tools run correctly.
- a73bceb: Reduce desktop navigation crowding by moving machine switching into a compact header control and removing automatic desktop section collapse.
- 9a3f2ce: Make navigation sections collapsible on desktop and auto-collapse completed context sections after selections.
- 271c990: Document machine federation across the website and add a Fleet guide for setup, trust model, remote plugins, and troubleshooting.
- 351ed03: Add a keyboard shortcuts settings editor with manual entry, recording, disabling, reset-to-default controls, and conflict/shadowing indicators.
- 65b4c76: Let Firefox copy only the selected chat text instead of replacing selections with the full message.
- d66eccc: Keep all-file prompt suggestions active while typing file names with spaces, and include git-tracked/untracked matches when broad all-file scans miss them.
- f7eff88: Make the app refresh control perform a full page reload directly instead of opening refresh-data options.
- ad963a2: Simplify the mobile location breadcrumb by hiding the machine crumb when there is only one configured machine and removing activity indicators from breadcrumb items.
- f3e19d1: Add keyboard-first navigation for focusing Machines, Projects, Workspaces, Sessions, and the chat composer.
- b35ce1d: Reduce repeated machine and workspace details in the chat status bar and workspace tool header, keeping compact session metrics right-aligned.
- c57f24d: Allow PI WEB plugins to mark themselves as machine-specific so the gateway copy stays local-only and remote machines can provide their own status/plugin UI.
- 25d8188: Keep the documentation site's GitHub and theme controls visible in mobile portrait layouts.
- ef22247: Keep the selected remote machine during transient reconnects instead of switching the web UI back to Local.
- 0118e6e: Keep archived parent sessions visible in the current session tree while they still have unarchived children.
- 058fdee: Clarify plugin docs and website copy around private PI WEB APIs and the supported helper surface.
- b616684: Add draggable, persistent side panel resizing for the web UI navigation and workspace panels, including reset actions.
- 06052ea: Respect Pi session directory settings in pi-web sessions, including project-local Pi settings, while allowing cwd-scoped session operations without breaking legacy id-only routes.
- b2a7975: Align the desktop machine badge status to the right edge of the badge.
- a3b5b72: Add safe bulk session actions for archiving current sessions and permanently deleting archived sessions, with runtime capability checks for remote compatibility.
- 9dd59c0: Show model response errors in the chat transcript instead of leaving the conversation blank.
- 4bc390a: Keep machine/session navigation snappy by deferring expensive Pi-Web status refreshes and caching status checks.
- 577594a: Allow sidebar action/detail menus to expand beyond their list section when only a few rows are shown.
- f501f9d: Pin navigation activity indicators to the top-right of list chips so active projects, workspaces, and sessions no longer shift their labels.

## 1.202606.1

### Patch Changes

- 93b50e6: Replace add-machine browser prompts with a PI WEB form that asks for the remote URL first, suggests a machine name, and supports an optional bearer token.
- 08f69d0: Document built-in PI WEB plugins, including configuration guidance for Workspace Tasks.
- 9c3dafc: Delete workspaces through a server-side operation that closes target workspace terminals before running the worktree removal command, preventing stale machine activity indicators.
- 159f533: Fix workspace selection in the web UI so local machine project and session loading no longer fails with `api is not defined`.
- 82ba2e0: Prevent malformed session prompt API calls from crashing the session daemon.
- f2d211d: Harden remote machine plugin asset proxying so plugin asset URLs cannot escape the remote plugin directory.
- ccd4a76: Hide the Machines navigation section when only one machine is configured, align Machines list spacing with the other navigation sections, and add a remove action to remote machine rows.
- 193c9d0: Show machine activity indicators when sessions or terminals are active on any workspace for that machine.
- b5f8810: Add machine-scoped local project, workspace, file, and git API aliases as the next step toward machine federation.
- 4495a26: Make the mobile Actions entry available from the top context controls and remove the redundant PI WEB navigation header on mobile.
- 4548e5c: Use compact icons, initials, and inline badges for the mobile main tab bar so tabs are easier to fit without losing horizontal scrolling; let workspace panel plugins provide custom SVG tab icons; and add icons for bundled Info, Updates, and Tasks plugin panels.
- e352dce: Fall back to the local machine when a bookmarked or restored remote machine is offline, and clear stale remote workspace route state.
- bd8d1f1: Keep workspace tool tab icons visible in the desktop workspace panel and collapse tab names only in compact panel widths.
- 30fb960: Preserve machine, workspace, session, and terminal navigation memory across reloads within each browser tab.
- 08f69d0: Add plugin enablement settings so discovered PI WEB plugins can be disabled before the browser imports them.
- e3533eb: Add documented plugin context helpers for machine-scoped workspace files and terminal commands, generate plugin API declarations from source, and move bundled plugins away from direct PI WEB API calls.
- 8cd2bba: Keep the PWA refresh control menu visible above mobile tab navigation and workspace tab content.
- b3bb732: Remember each machine's last selected project, workspace, session, and workspace tool when switching machines in the web UI.
- a142f5e: Add remote machine federation so PI WEB can register trusted remote runtimes and proxy their projects, workspaces, sessions, files, git state, activity, and terminals through the current web server.
- b9be7de: Load trusted PI WEB plugins from selected federated machines with machine-scoped actions, workspace panels, labels, proxied plugin assets, and gateway-preferred duplicate handling.
- f1c8f1f: Clean up the workspace panel plugin context by moving render invalidation to `context.host.requestRender()` and deprecating the legacy runtime-only `openTerminal` alias in favor of `context.terminal.open()`.
- 4495a26: Add a deep-linked Settings UI for editing the active PI WEB config file and viewing registered keyboard shortcuts.
- a58c211: Add shortcut preferences to the PI WEB config schema so keyboard shortcuts can be overridden or disabled by action id.
- 0405b38: Add the first machine registry API and show the synthesized Local machine in the web UI as the foundation for machine federation.
- 4bc0010: Add workspace file and render helpers to plugin workspace label callbacks so labels can load workspace-scoped metadata without hidden panels.
- 08f69d0: Prevent redundant Workspace Tasks panel re-renders from resetting mobile scroll position or replacing task buttons mid-click, and show feedback for stale, cancelled, or already-starting tasks.
- 08f69d0: Bundle Workspace Tasks with PI WEB as a built-in plugin for running `.pi-web/tasks.json` commands in workspace terminals.

## 1.202606.0

### Patch Changes

- 6c094af: Keep slash command autocomplete visible above the chat status indicator.
- bad3a18: Add an action-palette command for deleting browser-cached new sessions, while keeping archive and delete session actions context-specific.
- fdd2cf2: Keep chat file mention suggestions working on installations that do not have ripgrep available, add an all-file `@` mention mode, stop hiding directories in the file explorer, and report optional ripgrep availability in `pi-web doctor`.
- a038da6: Fix mobile browser layout so the app no longer leaves an extra bottom gap above browser controls while preserving standalone PWA safe-area spacing.
- 9c80eb0: Avoid suggesting unavailable `pi-web` restart commands for local checkout installs, and show native service commands only when PI WEB can detect matching service files.
- 5090661: Add `pi-web version` and include installed and running PI WEB version details in doctor output.
- 9c80eb0: Rename the PI WEB status workspace tab to Updates so version and restart guidance is easier to find.

## 1.202605.14

### Patch Changes

- 3bd4773: Correct the chat history range label when normalized display messages are fewer than the raw session transcript entries.
- 1c1740a: Keep left navigation section titles visible while project, workspace, and session lists scroll.
- 5737b22: Add a collapse control for the left navigation panel in wide and two-panel layouts.
- 50f1ddc: Refresh session list message counts from live session status updates.
- c73ac5b: Keep PWA navigation bars visible after returning to the app from the background.
- 2abd1d9: Queue prompts submitted during session compaction in pi-web and deliver them only after compaction finishes.
- 958596a: Make `pi-web status` print a concise service health report without invoking paged system service output.
- f569467: Add an optional terminal soft-key bar for common control, navigation, and Meta-style key sequences, with mobile-friendly defaults and a persistent toggle.
- 61a763a: Keep the chat status indicator bubble above sticky message titles.
- 559c6f6: Add a desktop edge control for collapsing and expanding the workspace tools panel.

## 1.202605.13

### Patch Changes

- 57a6a4a: Improve `pi-web doctor` to report missing commands safely, skip Linux systemd checks on non-Linux platforms, and avoid misleading restart advice after the macOS node-pty permission workaround.
- 34e657d: Add a `pi-web doctor` diagnostic for the upstream macOS node-pty `spawn-helper` permission issue, including the workaround and tracking links.
- 8247281: Add macOS LaunchAgent service installs and a shared development install mode with `pi-web install --dev`.
- 4bfd4ac: Add homepage and remote-first website copy that explains PI WEB's persistent-by-default agent workflow.
- 679008d: Fix workspace and project activity indicators so stale session activity clears instead of reappearing after idle sessions.
- 56fa641: Restore spellcheck and autocorrect for prose in the web chat prompt while keeping command-like input protected from autocorrection.
- 711c4f3: Run workspace deletion and configurable workspace actions in visible PI WEB terminals with reload-safe command-run tracking, mobile-friendly cancellation, and shell continuation after command completion.

## 1.202605.12

### Patch Changes

- 13bb8e4: Add a theme-aware dash favicon and uppercase PI WEB page titles.
- 428f7bb: Add a session list action to archive a session together with its descendant sessions in the same workspace.
- f4aeb06: Make the mobile location breadcrumbs clickable so they open project, workspace, or session selection directly.
- 5bc2542: Extend chat diff row backgrounds across the full horizontal scroll area.
- 9e3d272: Prefill the prompt editor with the selected user message after forking a session.
- 23e82e1: Improve empty states for workspace tools and session selection when no project, workspace, or session is selected.
- a1e903f: Add cached image previews up to 10 MB to the workspace file browser for common image file types.
- df20563: Add refresh controls when PI WEB is launched as a PWA, with action palette commands for refreshing app data or reloading the page.
- 2f5293a: Fix mobile workspace panels, including the PI WEB status panel, so overflowing content remains scrollable on iPhone.
- 3409b0a: Name newly forked and cloned web sessions with readable Fork and Copy counters based on the source session title.
- 6a8f2f2: Prevent the message composer from inserting a stray blank line when starting a new session with the keyboard shortcut.
- 1546143: Add PWA manifest icons so installed PI WEB apps use the project icon.
- 1546143: Standardize user-facing PI WEB branding in uppercase across the app, docs, and install metadata.

## 1.202605.11

### Patch Changes

- 1f06b25: Make the Pi Web light/dark themes the default automatic theme pair and keep Classic as the fallback for missing theme selections.
- 619840a: Clear stale workspace activity indicators when sessions become idle or all remaining sessions are archived.
- 9d4a017: Deep-link terminal selection so action-created terminals open directly and reload back to the same terminal.
- 698a899: Load and watch first-party workspace plugin packages from the single Pi Web development command without requiring local symlinks.
- fb7903f: Document and harden separate Pi Web plugin package development, including the Actions plugin refresh flow and public terminal navigation helper.
- 32182a5: Allow Pi package installs to create systemd services from bundled Pi Web entrypoints when `pi-web-server` and `pi-web-sessiond` are not on the service shell PATH.
- 8fbdd6e: Prevent resize observers from attaching to missing UI elements during panel rerenders.
- 1f06b25: Keep loading other external plugins when one plugin fails during registration.
- 2631a63: Add persistent project, workspace, and session context in the web UI so mobile users keep their location visible while navigating between panels and chat.
- 3da2fcf: Add in-place overflow lenses for workspace rows so truncated workspace labels and plugin links can be read or clicked, and cap long project and session names to two lines.
- 894c4d0: Avoid automatically reselecting archived-only sessions unless an archived session was explicitly selected, and let closing the archived section clear archived session selection.
- cf1b0ed: Replace the workspace hover lens with a workspace actions/details menu so metadata remains accessible without blocking list scrolling or shifting rows.
- ea5d863: Preserve chat scroll positions more reliably across session and workspace changes, and keep live event groups collapsed when users close them during streaming.
- 0a086c9: Keep action-palette plugin actions responsive when they change workspace tools or routes.
- 3cce6d2: Rework chat scroll restoration around explicit bottom and anchor positions so session navigation and streaming updates keep the user's reading position stable.
- e5bc87b: Add a Go to Terminal action with a keyboard shortcut and clarify that plugin shortcuts are default keybindings attached to actions.

## 1.202605.10

### Patch Changes

- fb9e524: Build bundled Pi Web plugins from TypeScript during development and release packaging while shipping browser-loadable JavaScript modules.
- b637add: Update static file serving and WebSocket dependencies to patched releases, removing controlled dependency warnings and npm audit findings.
- ebe5639: Show active session and terminal activity on project and workspace rows so background work is visible from navigation.

## 1.202605.9

### Patch Changes

- 9c028a7: Move archived session files out of active Pi session directories so normal session lists no longer scan archived histories.
- 1d8dba9: Fix the homepage Keep control card icon so it renders clearly across browsers.
- c5dc655: Replace the chat history banner with a count-based conversation position meter that shows approximate message position without extra requests.
- 6f7713f: Contain long edit diff lines inside the diff viewer so they scroll horizontally within the tool card instead of widening the chat transcript.
- ee6f60f: Improve Pi Web tool cards for edit operations with live preview updates, paired call/result display, and rendered diffs that match the TUI more closely.
- 545499a: Add friendlier rotating in-progress response notices when opening a chat mid-reply.
- 71ce2fb: Make workspace navigation bars horizontally scrollable on desktop and mobile, with side shadows showing when more items are available.
- 547b6e6: Expand the live trailing events group while a session is active, then collapse it again once readable conversation output appears.
- e89441f: Make the mobile navigation panel sections collapsible so projects, workspaces, and sessions can each use more screen space.
- babb802: Add a beta-labeled Pi Web status panel with update instructions tailored to global npm, Pi package, or local installs. The panel appears for update/restart messages and stays visible for local or unknown installs, while keeping the bundled Info plugin as the minimal documented plugin example.
- 6f7713f: Keep chat bubble and event group headers sticky while scrolling so long messages remain easier to orient within the transcript.
- b51d56c: Add theme tokens, a theme picker, and built-in current/docs-inspired themes for the Pi Web UI.

## 1.202605.8

### Patch Changes

- c77c47c: Document the Pi Web CalVer release rule so releases use the release month, increment the patch component for additional releases in the same month, and require explicit user confirmation before any breaking major release.
- 3099579: Document and tighten the Pi Web plugin API around explicit `piWeb.plugins` metadata, versioned browser modules, AI-oriented local plugin development, website plugin docs on pi-web.dev, feedback guidance, and resilient discovery that skips invalid plugins without hiding valid ones.

## 1.202605.7

### Patch Changes

- aab9ffb: Preserve newly started empty sessions and their prompt drafts across browser reloads until the user deletes them.
- c5bc855: Improve `pi-web doctor` and `pi-web install` to use the detected bash, zsh, or fish login shell, verify the systemd user service context can find required commands before installation, and print shell-specific PATH setup advice without persisting transient PATH values.
- 9b1b1bb: Fix the docs mobile navigation so FAQ pages no longer overflow and compact the GitHub/theme controls on small screens.
- 0aa0a13: Fix chat history reloads so previously displayed messages are not duplicated from the browser cache.
- 42cad58: Add remote-first development positioning to the website and docs, including a philosophy page and laptop-versus-server FAQ guidance.
- c66d834: Add a static Pi Web website with installation docs, troubleshooting FAQ, and GitHub Pages deployment.
- 6a8f8b6: Add global web UI `/login` and `/logout` flows for configuring API key and subscription provider authentication.

## 1.202605.6

### Patch Changes

- 559436c: Install Pi Web services from the Pi extension using the normal login-shell command shims instead of hardcoded Node paths, so sessions use the same PATH for node and npm.
- c547478: Keep mobile workspace selection in the Sessions view so users can confirm the remembered session before opening chat, and restore mobile URLs without an explicit view back to Sessions.
- 42b9c53: Remove unsupported direct GitHub install instructions from the README.

## 1.202605.5

### Patch Changes

- a807569: Fix browser terminal sizing so progress/status lines update in place instead of wrapping when the PTY size has not caught up with the visible terminal.
- d064c4e: Improve package gallery discoverability for remote web UI and browser control plane searches.

## 1.202605.4

### Patch Changes

- 7a9e7db: Copying selected rendered chat markdown now places the raw markdown source on the clipboard.
- cf43c95: Formalize release notes with Changesets and project-local skills for changelog and npm publishing workflows.
- e12382c: Keep a new prompt separate from the stopped prompt after aborting a session turn.

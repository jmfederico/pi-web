# Scheduled agent tasks (beta)

This optional plugin is in beta.

Schedule agent work from an ordinary PI WEB conversation. At each due time, the plugin starts a normal conversation in the chosen workspace and records the dispatch. Use the read-only **Scheduled tasks (beta)** tab to review schedules and execution history; ask an agent to make changes.

The dashboard URL remembers your view, selected task, history filters, and page. Reload the tab or use your browser’s Back and Forward buttons to return to that position.

This is separate from [Workspace Tasks](plugins.md#workspace-tasks), which runs project commands in terminals from `.pi-web/tasks.json`.

## Install and enable

Scheduled agent tasks ships with PI WEB as an optional package, `@jmfederico/pi-web-scheduled-tasks`. It is not installed automatically, and its web plugin is disabled by default.

1. On the machine that will run the schedules, open **Settings → Packages & plugins → Available packages** and install **Scheduled agent tasks (beta)**. Use the shipped package offered there; no separate npm publication is required.
2. Under the installed package on the same page, enable `scheduled-tasks`.
3. Optionally configure the default timezone below.
4. When safe, manually restart that machine's session daemon, then reload the browser. For an existing idle conversation, run `/reload` to load the package's extension and discovery skill, or start a new conversation.

**Restarting the session daemon interrupts active sessions and terminals.** Check active work first and restart from outside its hosted sessions. Follow the [plugin installation and restart guidance](plugins.md#install-and-manage) for your deployment. A browser refresh, web/API restart, or conversation `/reload` alone does not activate the backend or changed plugin settings.

Installation and settings apply to the machine selected in Settings. Each task targets a registered project and workspace on that same machine. An agent's task tools use its conversation's machine, not the browser's selected machine; this is not a cross-machine scheduling service.

## Default timezone

Set `plugins.scheduled-tasks.settings.defaultTimezone` in the machine's global [PI WEB configuration](config.md). For example, merge this into `$PI_WEB_CONFIG`, or the default `$XDG_CONFIG_HOME/pi-web/config.json` (`~/.config/pi-web/config.json` when unset):

```json
{
  "plugins": {
    "scheduled-tasks": {
      "enabled": true,
      "settings": {
        "defaultTimezone": "Europe/London"
      }
    }
  }
}
```

Use an IANA timezone such as `Europe/London`, `America/New_York`, or `UTC`. Settings currently edits enablement, not this timezone value. The plugin reads machine-global settings at activation; restart the session daemon when safe to apply a change. It does not use project-local timezone overrides.

There is no built-in timezone default. If a request omits the timezone, the tools use the configured default. Without either, the agent must ask you rather than guess from the browser, machine clock, or interface region settings. Every saved task stores its resolved timezone explicitly; changing the default does not reschedule existing tasks. An invalid configured timezone prevents backend activation.

## Ask an agent to schedule work

Describe the work, target workspace, and timing in a conversation on the scheduling machine. For example:

> Every weekday at 09:00 Europe/London, review new issues for this project and summarize anything needing a decision. Read `maintenance/issue-review.md` for the review criteria.

Or request a one-off investigation with a specific date, time, and timezone. These are prompts for ordinary agents, not built-in GitHub or maintenance integrations. The dispatched conversation has the normal session's capabilities and access; any credentials or external integrations must already be available there.

The package includes a small `scheduled-tasks` discovery skill. Its `scheduled_tasks_*` tools are **deferred**: their full schemas are not automatically added to every conversation. Agents find them through `tool_search` or codemode `searchTools` and inspect the `scheduled_tasks` namespace before use. Tool discovery may succeed while backend calls remain unavailable if the web plugin is disabled, not yet activated, or unhealthy. The backend requires a supporting PI WEB-hosted session; it does not fall back to a standalone HTTP scheduler.

Agents can discover registered project/workspace IDs, create and inspect tasks, replace definitions, pause/resume, archive, permanently delete archived tasks, manually dispatch, inspect history and exact execution context, and report outcomes. There is no additional plugin-specific approval gate, including for task-dispatched agents. Normal session permissions and instructions still apply.

Edits use the current task revision to avoid silently overwriting another change. Agents should inspect first and preserve unchanged fields when replacing a definition.

## Model and thinking overrides

Tasks accept optional `model` (an exact `provider/model-id`) and `thinkingLevel` (`off`, `minimal`, `low`, `medium`, `high`, `xhigh`, or `max`). Ask the scheduling agent to include either or both. Omitted values stay unset in the task: each execution uses the normal session defaults at that time, not defaults captured when the task was saved. When replacing a definition, omit an override to clear it.

At dispatch, the session host validates the requested settings before submitting the prompt. If the model is unavailable, the scheduler removes that override and uses the normal default model. If the thinking level is unsupported by the effective model, it removes that override and uses the normal default thinking level. Execution history records fallback notices and effective settings; the saved task keeps its requested overrides for future runs.

Fallback is limited to confirmed settings rejections before prompt submission. Provider errors during execution and ambiguous launch failures do not cause another execution with a different model.

## Schedules and future dispatches

- **One-off:** an ISO timestamp with `Z` or an explicit UTC offset, stored in UTC. The task still stores an explicit timezone.
- **Recurring:** a deterministic five-field cron expression, with minute granularity, interpreted in the task's timezone. For example, `0 9 * * 1-5` means 09:00 Monday–Friday in that zone. Timezone and daylight-saving transitions follow the cron parser; this is not a fixed elapsed-time interval. Randomized `H` expressions are not supported.
- **Shared context:** optional workspace-relative file references. The dispatched agent reads their current contents; the plugin preserves the references, not snapshots of the files.

The scheduler runs without an open browser while its owning session daemon and machine are running. It cannot wake a sleeping machine or dispatch while the daemon is stopped. On startup, it skips missed recurring occurrences and dispatches an overdue one-off once. Each recurring occurrence is independent: an earlier execution without an outcome report does not block the next.

Pausing stops future scheduled dispatches. Archiving also prevents manual dispatch. Neither action changes conversations already started. Manual dispatch is allowed while paused and does not consume the next scheduled occurrence. Editing a consumed one-off's prompt does not schedule it again; explicitly changing its schedule does.

To permanently remove a task, archive it first, then ask an agent to delete it. Deletion requires the archived task's current revision and removes the task, every saved definition revision, and all execution history and outcome reports. It cannot be undone. Existing conversations and their transcripts remain intact and are not stopped; reporting outcomes for deleted executions fails. Deletion is temporarily rejected while a dispatch is being admitted; wait for it to settle and inspect the task again before retrying.

Apart from the pre-prompt settings fallback above, there are no automatic execution retries. A scheduled occurrence is consumed even if launch fails or cannot be confirmed. Inspect its history and existing conversations before asking for another dispatch, especially when the result is uncertain.

## Tasks, executions, and conversations

These are separate records:

- A **task** defines instructions, target, schedule, timezone, and whether future scheduling is paused or archived.
- An **execution** records one scheduled or manual dispatch, including the exact task revision and instructions used, dispatch identity, and explicit outcome reports.
- A **conversation** is the normal PI WEB session created by that dispatch. Its transcript stays in ordinary session storage.

Execution history distinguishes these states:

| State | Meaning |
| --- | --- |
| `dispatching` | Launch has been reserved and is in progress. |
| `dispatched` | Launch was confirmed; no explicit outcome has been reported. |
| `completed` | An agent explicitly reported completion with a summary. |
| `errored` | An agent explicitly reported an error outcome with a summary. |
| `failed` | Launch was rejected before a conversation was published. |
| `uncertain` | Launch could not be confirmed or safely ruled out; inspect before redispatching. |

An interrupted `dispatching` record becomes `uncertain` on startup, rather than being blindly retried. Local database transactions protect records, but do not promise exactly-once session launch or external effects.

The initial message tells a dispatched agent its task and execution IDs, how to retrieve context with `scheduled_tasks_execution`, and how to report `completed` or `errored` with `scheduled_tasks_report`. Later explicit corrections are allowed; previous reports remain in history.

**Execution outcomes are not inferred from conversation activity.** Becoming idle, waiting for your answer, finishing a turn, encountering a session error, or closing a session does not change the recorded outcome. An execution can remain `dispatched` after its conversation stops. Reporting completion does not stop the conversation or disable a recurring task.

The plugin does not pause, resume, cancel, supervise, or change the capabilities of dispatched conversations. Continue or manage them through ordinary PI WEB session controls.

## Archive routine results

To keep routine executions out of your active session list, include archival conditions in the task's prompt. For example:

> Report the outcome first. If the task completed successfully and nothing needs my review, call `archive_self` alone and last. Otherwise, leave the session unarchived and request my attention when needed.

This is an instruction for the agent, not a scheduler rule. Reporting `completed` or `errored` alone never archives the conversation, and the self-archive tool does not enforce these outcome or review conditions. [Self-archival](config.md#self-archival) preserves the transcript and leaves the task's schedule and execution history unchanged. Existing tasks keep their current instructions until you explicitly update them.

## Read-only dashboard

The **Scheduled tasks** tab shows each task’s project, workspace, next scheduled run, and latest recorded outcome. **All tasks** shows tasks across the selected machine. Choose **Current project** or **Current workspace** to narrow the list to your current PI WEB selection. A confirmed launch with no report shows **No outcome reported**; that does not mean the conversation is still running.

- **Needs attention** shows tasks that could not start, whose start was not confirmed, or whose agent reported a problem on the latest run. The tab badge counts these non-archived tasks on the selected machine, even when the tab is closed.
- **Tasks** shows the other current tasks, with upcoming runs first. **Archived tasks** is collapsed by default.

Use **Tasks** for upcoming schedules and **Run history** to browse recorded runs across tasks. Both lists share the project/workspace scope. Run history shows 20 runs at a time, newest first. Use **Older runs** and **Newer runs**, or narrow the entire history by date and outcome. Dates include both endpoints and use your browser’s time zone. A scoped history includes runs recorded for that project or workspace, even if the task has since moved.

Select a task name in either list to see its current schedule and its run history. Go back to resume browsing the list you came from. Short reports appear inline; longer reports have a preview and a **Full report** disclosure. **Run details** contains the prompt used and technical details. **Open conversation** takes you to the exact session for follow-up.

The dashboard has no task-editing controls. Its collapsed help directs you to ask an agent in a conversation to create, change, pause, reschedule, or archive tasks. Agents also support manual dispatch. Workspace Tasks' separate **Tasks** tab runs terminal commands; it does not manage these schedules.

## Persistence and disabling

The plugin owns one SQLite database, `tasks.sqlite`, in its host-provided persistent `dataDirectory`, shared across projects for that plugin installation on the machine. No separate database service is required. The database stores task definitions and revisions, prompts, explicit timezones, schedules, execution history, outcome reports/corrections, and dispatch identity records. The plugin owns schema migrations.

These are machine-local managed records, not user-editable project configuration. Do not put task definitions in `.pi-web/config.json` or `.pi-web/tasks.json`. Shared context remains in workspace files; conversation transcripts remain in PI WEB session storage rather than being copied into SQLite. Keep the host's persistent data directory on persistent storage if deploying in a container.

Browser and daemon restarts, package updates, and disabling the plugin preserve its saved tasks and history. Disabling takes effect after the required session-daemon restart: until then, the active backend may still dispatch. Once disabled, it prevents future dispatches without controlling existing conversations. Agent resources may remain loaded, but backend calls fail explicitly while disabled.

To stop future scheduling without restarting the daemon, ask an agent to pause the relevant tasks. Manage already-dispatched conversations separately. Re-enabling resumes from saved records using the downtime rules above; it does not replay missed recurring work.

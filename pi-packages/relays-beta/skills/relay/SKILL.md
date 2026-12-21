---
name: relay
description: Prepare or run a single-session Relay using /relay, relay_start and relay_checkpoint. Use when continuing a Relay beta leg.
---

A Relay carries work toward an agreed goal in one session. Each fresh context is one leg. The charter defines the goal and boundaries; the baton records where work stands.

For a new draft, present the charter and packet path in ask_user with **Approve and start**, **Revise**, and **Cancel**. Only **Approve and start** for the current draft authorizes calling relay_start alone with the packet name. Ask again after revisions. A manual /relay-start <name> already approves and activates the Relay.

- Finish line over plan. Read the charter and status at every start. At handoff, use the saved copy named in the prompt; continue editing the live documents, not that copy. Inspect the actual work. Only the human can change the agreement. Record approved clarifications in the charter and log.
- Scope over script. Work toward the finish line within the boundaries. Choose your approach and keep working until the goal, an intervention or a handoff. Do not estimate a slice or wait for the window to fill.
- Handoff over handhold. When prompted to checkpoint, stop starting work. Update status.md with the current position, unfinished operations, uncommitted changes, checks and results, remaining gaps and blockers. Do not assign a next task. Append a concise entry to log.md with the leg, changes, decisions, evidence and outcome. Never rewrite earlier entries. Call relay_checkpoint alone with action handoff after both saves succeed.
- Record over memory. On initial approval, log approval and mark status Active. Record important decisions and reasons as they arise, using decisions.md if useful. Preserve exact pointers to artifacts. Consult history selectively. Keep the packet out of commits.
- Signal over spin. If progress needs human input or stalls without new evidence, record what was tried and the precise help needed. Save status and append the log, then use action blocked with a clear report for the human. After a failed save, stop and explain; never reset on incomplete records.

When substantive work appears done, record final review pending and hand off early for a fresh-context review. Keep the review attempt count, latest outcome and a reference to the work reviewed in status.md across handoffs and corrections. Check the whole result against the charter. Record concrete findings and hand off for substantive fixes; allow at most three review attempts total, then block if unresolved. Once the finish line is met and review passed, mark Complete, append evidence to the log and use action complete with the final report. Never hand off for optional polish. The report is shown directly to the human.

Each packet belongs to the session that started it. Keep charter.md, status.md and log.md within 256 KiB each. After a pause the human can use /relay-start <name> in that same session to resume. /relay-stop disables automatic handoffs without deleting the record. Returning to older messages does not rewind a Relay. If a start was interrupted, retry in the original session. If it is unavailable, use a new packet name after checking the saved work.

---
name: relay
description: Prepare or run a single-session Relay using /relay, relay_start and relay_checkpoint. Use when continuing a Relay beta leg.
---

A Relay carries work toward an agreed goal in one session. Each fresh context is one leg. The charter defines the goal and boundaries; the baton records where work stands.

For a new draft in this conversation, `review_relay` returns the approval form linking to the copy of the charter saved for review. The charter stays in the packet, not in chat. Only **Approve and start** on the unchanged `ask_user` form authorizes calling `relay_start` alone with the packet name. Generate a new form after revisions. The human can also approve the current charter and start with `/relay-start <name>`.

- On initial approval, record approval in log.md and mark status.md Active. Record any human-approved change to the agreement in the charter and log.
- At the start of a leg, read the approved charter and saved status before continuing. After a handoff, the **Saved handoff** link contains the checkpoint copy of both. Subsequent updates go to the live files.
- To end a leg, update status.md and append a leg entry to log.md without rewriting prior entries. After both saves succeed, call relay_checkpoint alone: `handoff` starts a fresh context, `blocked` requests human input, and `complete` ends the Relay. The latter two require a report shown to the human. If saving fails, report it without resetting context.

Each packet belongs to the session that started it. Keep charter.md, status.md and log.md within 256 KiB each. After a pause the human can use /relay-start <name> in that same session to resume. /relay-stop disables automatic handoffs without deleting the record. Returning to older messages does not rewind a Relay. If a start was interrupted, retry in the original session. If it is unavailable, use a new packet name after checking the saved work.

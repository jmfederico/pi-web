---
description: Prepare a Relay for approval and start it in a fresh worktree
argument-hint: "<what the Relay should achieve>"
---

Prepare a single-session Relay for a fresh worktree. Load the relay skill for the packet and Relay lifecycle. Clarify the requested goal, finish line, and boundaries with the human. If the goal is missing, ask for it. Do not start the work or create a worktree yet.

Choose a short unused name (letters, digits, hyphens, or underscores). In this checkout, draft `.pi-web/relays/<name>/charter.md`, `status.md` marked Draft, and `log.md` with a preparation entry. Do not overwrite another Relay or commit the packet.

Call `review_relay_worktree` with the draft name and any `branch`, `path`, and `base` set by project conventions or agreed with the human. Defaults are `relay/<name>`, `<main-checkout>-worktrees/<name>`, and this checkout's `HEAD`. The packet move requires the same filesystem. Pass the exact returned `context` and `questions` to `ask_user` alone; the form links to a saved copy of the draft charter and lists the proposed worktree, branch, and starting commit. Do not copy the charter into the form or chat.

- On **Approve and start**, call `dispatch_relay_worktree` alone with the same arguments used for review. It creates the worktree, moves the packet, and starts the Relay in a new session. Do not run Git worktree commands, move the packet yourself, or call `relay_start` in this conversation.
- On **Revise**, resolve the changes, update the draft, and generate a new approval form. On **Cancel**, no selection, or if `ask_user` is unavailable, leave the draft inactive and stop. A chat message is not a form approval.
- Report the result and stay in this conversation. If dispatch fails, report the packet location and any partial result. Do not retry automatically or claim success without a start receipt.

<relay_task>
$ARGUMENTS
</relay_task>

---
description: Prepare a single-session Relay for approval
argument-hint: "<what the Relay should achieve>"
---

Prepare a Relay in this session's workspace. Load the relay skill. Use the discussion so far and the request below to agree on a recognizable finish line, requirements, limitations and scope. Clarify material gaps with the human. Do not start work yet.

Choose a short unused name (letters, digits, hyphens or underscores). Under .pi-web/relays/<name>/ create charter.md with the agreement, status.md with the current position marked Draft, and log.md with a brief preparation entry. Do not overwrite another Relay. Keep the packet out of delivery commits. Reference existing specifications where useful.

Call `review_relay` with the draft name. Pass the exact returned `context` and `questions` to `ask_user` alone and last. The form links to the copy of the charter saved for review. Do not copy the charter into the form or chat.

On **Approve and start**, call `relay_start` alone with the approved packet's name, not its path. On **Revise**, clarify the changes, update the draft and generate a new approval form. On **Cancel** or no answer, leave the draft inactive and stop. If the charter changes, ask again before starting. If `ask_user` is unavailable, link to `.pi-web/relays/<name>/charter.md` with the actual name and invite the human to enter `/relay-start <name>` to approve the current charter and start.

<relay_task>
$ARGUMENTS
</relay_task>

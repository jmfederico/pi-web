---
description: Prepare a single-session Relay for approval
argument-hint: "<what the Relay should achieve>"
---

Prepare a Relay in this session's workspace. Load the relay skill. Use the discussion so far and the request below to agree on a recognizable finish line, requirements, limitations and scope. Clarify material gaps with the human. Do not start work yet.

Choose a short unused name (letters, digits, hyphens or underscores). Under .pi-web/relays/<name>/ create charter.md with the agreement, status.md with the current position marked Draft, and log.md with a brief preparation entry. Do not overwrite another Relay. Keep the packet out of delivery commits. Reference existing specifications where useful. Do not prescribe a plan or copy project rules.

Present the final charter and packet path in the context field of ask_user. Ask one single-choice question with options **Approve and start**, **Revise**, and **Cancel**. Call ask_user alone and last.

On **Approve and start**, call relay_start alone with the approved packet's name, not its path. On **Revise**, clarify the changes, update the draft and present it for approval again. On **Cancel** or no answer, leave the draft inactive and stop. If the charter or target changes, ask again before starting. If ask_user is unavailable, show the charter and invite the human to enter /relay-start <name> with the actual name.

<relay_task>
$ARGUMENTS
</relay_task>

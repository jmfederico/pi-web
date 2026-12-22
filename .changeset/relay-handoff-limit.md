---
"@jmfederico/pi-web": patch
---

Add an optional token limit for Single-session Relay (beta) handoffs, so Relays on models with large context windows can move to a fresh context sooner. Without a limit, handoff timing is unchanged.

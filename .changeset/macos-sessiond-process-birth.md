---
"@jmfederico/pi-web": patch
---

On macOS, the session daemon now records when its process started. Once it has started with the update, a reused PID after a reboot no longer makes an old ownership marker look like a live daemon when the start times differ.

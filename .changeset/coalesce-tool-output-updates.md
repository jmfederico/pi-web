---
"@jmfederico/pi-web": patch
---

Reduce the traffic a long-running Bash tool sends to the browser by holding intermediate output updates and publishing only the latest one, so a tool that streams a build log no longer re-sends everything it has printed so far.

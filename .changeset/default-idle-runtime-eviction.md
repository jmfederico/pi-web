---
"@jmfederico/pi-web": patch
---

Free memory by unloading eligible session runtimes after 30 minutes of inactivity by default. Saved conversations reopen on demand. Existing timeout settings still apply; set `sessionIdleEvictionMs` to `0` to keep idle runtimes loaded.

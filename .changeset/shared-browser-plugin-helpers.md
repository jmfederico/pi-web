---
"@jmfederico/pi-web": patch
---

Add stable browser plugin API v6. Every plugin callback, and background work, gets the same helpers for the right conversation, workspace and machine, with consistent errors. Plugins can declare the oldest v6 minor version they need. Existing v5 and v4 browser plugins remain supported.

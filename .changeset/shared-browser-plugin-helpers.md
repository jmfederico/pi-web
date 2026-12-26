---
"@jmfederico/pi-web": patch
---

Add stable browser plugin API v6. Every plugin callback, and background work, gets the same helpers for the right conversation, workspace and machine, with consistent errors. Any contribution can observe browser state and workspace changes, act on saved messages, and preserve the originating conversation across nested previews. File previews retain workspace capabilities when the host verifies the file source, not from forwarded IDs alone. Plugins can declare the oldest v6 minor version they need. Existing v5 and v4 browser plugins remain supported.

---
"@jmfederico/pi-web": patch
---

List workspace directories faster. The Files explorer now asks for a directory listing without per-entry size and modification time, which the explorer never displayed. Listing a large directory no longer stats every file in it.

Plugin API: `WorkspaceFileRequestOptions.metadata` is new. Set it to `"none"` to skip per-entry size and modification time in a directory listing. The default keeps the previous behavior.

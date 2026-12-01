---
"@jmfederico/pi-web": patch
---

Keep plugin file writes and moves inside the workspace. Writing through a missing or outside symlink is now refused, folders are no longer created outside the workspace before a path is rejected, and moving a symlink renames the link instead of its target.

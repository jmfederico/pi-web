---
"@jmfederico/pi-web": patch
---

Fix `pi-web update` on global npm installations when using npm 12, which returns a single-element JSON array from `npm view ... version --json`.

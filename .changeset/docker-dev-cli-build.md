---
"@jmfederico/pi-web": patch
---

Fix Docker development builds so the PI WEB CLI includes the runtime modules it imports. `pi-web update` can start instead of exiting because those modules were missing.

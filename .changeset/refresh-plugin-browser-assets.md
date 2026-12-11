---
"@jmfederico/pi-web": patch
---

Reload the browser to pick up plugin UI rebuilds without restarting the session daemon. Locally installed plugin UIs can use the running backend while a backend update is pending. Distributed packages keep the last matching UI if it is still cached.

---
"@jmfederico/pi-web": patch
---

On macOS, the session daemon can recognize a reused PID after reboot when both the recorded and current process start times are available and differ. If either start time is unavailable, it still checks whether the PID is alive.

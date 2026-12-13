---
"@jmfederico/pi-web": patch
---

Truncate oversized plugin backend channel payloads (close reasons and error messages) in linear time instead of quadratic. The truncated output is byte-identical; only over-limit inputs are affected, and normal-sized payloads are unchanged.
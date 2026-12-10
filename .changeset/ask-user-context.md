---
"@jmfederico/pi-web": patch
---

Show proposals in agent question forms. `ask_user` accepts optional Markdown context that the form renders above its questions, and the scheduled-tasks skill puts the proposed task there. Claude models often drafted proposals only in hidden thinking before asking for approval, so the user never saw what they were approving.

---
"@a11ign/screenreader-worker": patch
---

Frozen-page mode guards every target (A11-703). The guard auto-attaches to out-of-process frames and workers (flattened sessions) and pauses their requests too; every blocked request is counted from every session. A blocked document request is answered with a 204, so a page that sets `top.location` to another host stays on the frozen page, and a frame that arrives on another host is put on an empty document instead of Chromium's focusable error page. The `frozenPage` and `frozenPageBlocked` marks gain `targets`, `navigationsBlocked` and `unguardedTargets`.

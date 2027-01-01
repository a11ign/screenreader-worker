---
"@a11ign/screenreader-worker": patch
---

A Tab walk made after the page was loaded again now confirms its start before it records a stop, for both readers: NVDA puts its cursor back where it was before a load of the same address, and its Tab went on from there. A start that cannot be confirmed in three tries makes `focusOrder` a failed observation instead of a finished walk. The `focusOrder` mark gains `startConfirmed` and `loop` (the run a walk that goes round repeated). Capture protocol 69 (A11-1220).

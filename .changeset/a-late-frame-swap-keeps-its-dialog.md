---
"@a11ign/screenreader-worker": patch
---

A dialog in a frame that moves to another process is no longer lost when the old process reports the move last. A frame whose
dialogs could not be watched is now counted in the `dialogWatch` mark's `frames.failed` (A11-1016).

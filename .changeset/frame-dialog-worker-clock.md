---
"@a11ign/screenreader-worker": patch
---

A dialog in a frame is no longer dated late by however long its report takes to arrive: each frame document's clock offset is measured and the page's own time is used, so the event keeps the right `atMs`, `step` and order (A11-1140).

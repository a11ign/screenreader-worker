---
"@a11ign/screenreader-worker": patch
---

Diagnostics only (A11-990). The `timersHeld` mark keeps each report of a document's visibility with its time (`visibility`) and says when it was written (`markedAtEpochMs`). A capture with our own NVDA that is about to fail with `own-nvda-no-document` first writes a `noDocument` mark: the page's `visibilityState` and `hasFocus()` at that moment, the number of browser processes, the foreground window and every visible top-level window. No `CAPTURE_PROTOCOL_VERSION` change.

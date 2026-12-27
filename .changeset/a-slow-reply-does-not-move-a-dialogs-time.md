---
"@a11ign/screenreader-worker": patch
---

A dialog's time in `dialogEvents` no longer includes how long the page's reply took to reach the worker (A11-1021). The worker measures the offset between the page's clock and its own, so a slow reply no longer gives a top-document dialog a later `atMs` or the wrong `step`; where the clock cannot be sampled at all, the time is converted as before. `CAPTURE_PROTOCOL_VERSION` is unchanged.

---
"@a11ign/screenreader-worker": patch
---

With `frozenPage.holdTimers` (experimental, off by default), a page hidden by a new tab (a `target="_blank"` link) has its clock moved without waiting for frames it no longer gets, so the capture is not marked void for it, and the `timersHeld` mark's new `ceilings` says why a move reached its ceiling (A11-988).

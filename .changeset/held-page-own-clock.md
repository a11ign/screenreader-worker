---
"@a11ign/screenreader-worker": patch
---

With `frozenPage.holdTimers` (experimental, off by default) a page's timers, animation frames, `Date` and `performance.now` now run on a clock of its own that moves a fixed amount before the reading and for each input, never with real time, and the `timersHeld` mark says how far it moved and whether the capture is void (A11-985).

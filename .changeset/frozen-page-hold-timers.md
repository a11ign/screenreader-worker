---
"@a11ign/screenreader-worker": patch
---

A frozen-page capture can ask for `frozenPage.holdTimers` (A11-974, for experiments, off by default): the page's script timers get 2 s of page time and are then parked, and a `timersHeld` mark says what was held and what still changed.

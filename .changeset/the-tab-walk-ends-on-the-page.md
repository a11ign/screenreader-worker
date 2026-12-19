---
"@a11ign/screenreader-worker": patch
---

The Tab walk ends on the page or at its 150-stop cap, never on the clock: the time it needs is held back from the structure sweeps (150 s), a walk that reaches its 200 s safety limit fails the capture as `focus-walk-deadline` and is retaken once instead of being recorded short, and a CDP `left-page` with tabbable elements still ahead is retried once from the last stop before it ends the walk. `focusOrder` now records `lastPhrase`, `tabbableAtStart`, `walkMs`, `msPerStop` and, for a left-page end, `leftPageFocus`, `tabbableAfter`, `leftPageRecovered` and `leftPageEarly`.

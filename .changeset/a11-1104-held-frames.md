---
"@a11ign/screenreader-worker": minor
---

With `frozenPage.holdTimers` (experimental, off by default) a page with a frame Chromium does not render, or one whose scripts cannot run, no longer ends its moves at their ceiling (A11-1104). `void` and `unprompted` in the `timersHeld` mark changed their meaning: `keptChanging` is judged for each document, a later preparation starts the change watch again, and an input's ceiling is 5 s instead of 2 s. Do not compare held captures from before and after this release.

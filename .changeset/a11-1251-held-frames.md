---
"@a11ign/screenreader-worker": minor
---

With `frozenPage.holdTimers` (experimental, off by default) the frame callbacks that are due run in one pass, as a browser's frame runs them, so a page whose own tasks keep asking for frames no longer voids as `framesPiledUp` for that alone (A11-1251). Do not compare held captures from before and after this release.

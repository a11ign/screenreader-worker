---
"@a11ign/screenreader-worker": minor
---

With `frozenPage.holdTimers` (experimental, off by default) the frame callbacks that are due run in one pass, as a browser's frame runs them, so a page whose own tasks keep asking for frames no longer voids as `framesPiledUp` for that alone; and the page's clock does not pass a media load that is under way, for up to 1 s of real time (A11-1251). Each document of the `timersHeld` mark says `mediaGivenUp`. Do not compare held captures from before and after this release.

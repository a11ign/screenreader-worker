---
"@a11ign/screenreader-worker": minor
---

With our NVDA, a key now waits until the page near what it reads, and NVDA's buffer, have caught up, and after a load until the whole page has. A still page is not waited for. The waits are recorded in `ownNvdaRecord` (`caughtUp` on a step, `catchUp` for the capture). `ownCatchUp: false` turns the rule off, for measuring only. It needs an add-on build whose `hello` says `nearLine` (run 52333225670); an older one is refused as `own-nvda-build-outdated`. Capture protocol 66.

---
'@a11ign/screenreader-worker': patch
---

`ownFocusPlace: "wait"` is taken out (it is now a 400); `"record"` stays, without the wait's fields (a step's `endedBy`, and the totals `waits`, `waitedMs` and `ceilings`). The missing "off screen" on 18633 was the page standing differently, not a late browser tree (A11-1124).

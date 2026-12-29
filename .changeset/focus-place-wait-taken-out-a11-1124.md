---
'@a11ign/screenreader-worker': patch
---

`ownFocusPlace: "wait"` is taken out (it is now a 400); `"record"` stays. The missing "off screen" on 18633 was the page standing differently, not a late browser tree (A11-1124).

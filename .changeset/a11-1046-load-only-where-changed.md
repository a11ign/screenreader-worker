---
"@a11ign/screenreader-worker": patch
---

Before `focusContext`, `focusReveal` and the press step, the page is loaded again only where it is not as its last load left it: focus and scroll are put back, and DOM changes, address, scroll, selection, form values and input events are compared. Each load's mark says what differed, or `skipped: "pageAsLoaded"`. `loadBeforeEveryProbe: true` makes every load, to compare the two. Capture protocol 65 (A11-1046).

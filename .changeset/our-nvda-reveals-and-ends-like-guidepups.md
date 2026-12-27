---
"@a11ign/screenreader-worker": patch
---

Our own NVDA: where the buffer refresh before the 1.4.13 reveal walk is refused because NVDA is in no document, the page is loaded again before the walk, so a live region an earlier walk filled is heard appearing. A sweep's `Control+End` waits for the buffer to be quiet (100 ms, at most 500 ms), so an element the page has just shown at its end is there to land on (A11-1013). The guidepup backend is unchanged.

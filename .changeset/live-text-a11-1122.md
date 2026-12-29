---
'@a11ign/screenreader-worker': patch
---

On a page whose live region never stops, our own NVDA reader no longer takes the page's speech as a key's answer or waits for silence before Enter, and every probe whose walk fails says so (`failed`, `notReached`) instead of reading as a page with nothing there (A11-1122).

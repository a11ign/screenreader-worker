---
"@a11ign/screenreader-worker": patch
---

Our own reader no longer waits 5 s where NVDA has no document: it asks where the focus is and ends on what NVDA says, and
reaching the limit is an error with its reason. The page is brought to the front before NVDA is asked, and Control before
an Enter no longer waits a second for a `cancel` that is not coming (A11-1116).

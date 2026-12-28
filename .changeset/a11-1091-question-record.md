---
"@a11ign/screenreader-worker": patch
---

`ownNvdaRecord` keeps what was asked before each key of our NVDA (`question`), and a scroll the page watch had already
had the event of 50 ms or longer ago no longer holds the next answer for two more frames (A11-1091).

---
"@a11ign/screenreader-worker": patch
---

Our own NVDA: a Tab, Enter or Space that saw its browser event and an empty speech queue but heard nothing now waits for a first phrase until 500 ms after NVDA ran the key, so speech that came late is no longer logged as silence. Both backends: the route-change probe marks `headingFromTop` with what Control+Home read, what `h` said and the page's own first link.

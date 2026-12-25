---
"@a11ign/screenreader-worker": patch
---

A capture with `frozenPage` drops the blank page its launch opened on from the window's history, so a Back control no longer takes
the capture off the page. `CAPTURE_PROTOCOL_VERSION` is 55, so captures are taken again.

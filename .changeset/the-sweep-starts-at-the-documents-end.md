---
"@a11ign/screenreader-worker": patch
---

The structure sweep starts with the caret at the document's end on every capture, and a live region that updates during a step no longer replaces that step's element, so two passes of a page list their headings, links and other rows in the same order. `CAPTURE_PROTOCOL_VERSION` moves from 28 to 29.

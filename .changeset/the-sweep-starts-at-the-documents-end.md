---
"@a11ign/screenreader-worker": patch
---

The structure sweep starts with the caret at the document's end on every capture, so two passes of a page list their headings, links and other rows in the same order. `CAPTURE_PROTOCOL_VERSION` moves from 28 to 29.

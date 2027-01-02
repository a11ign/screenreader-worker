---
"@a11ign/screenreader-worker": minor
---

The window has its last size before the page is opened, so no `resize` reaches the page from the worker. The record
gains the `windowSized`, `viewportAtEnd` and `viewportChanged` marks, and the capture protocol is 73 (A11-1262).

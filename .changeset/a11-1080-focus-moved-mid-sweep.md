---
"@a11ign/screenreader-worker": patch
---

A sweep goes back to its place when the page moves the focus to any element, not only a field or a cross-origin frame
(A11-1080), and reads again the row that move left in doubt. A walk that cannot settle it ends `placeLost` and says the list is
incomplete. `CAPTURE_PROTOCOL_VERSION` 62 -> 63, so cached captures are taken again.

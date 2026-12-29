---
"@a11ign/screenreader-worker": minor
---

A held page's zero-delay run ends: it takes only what is due when it starts, so a page that spins on the clock can no
longer keep every later move from starting.

A move that reaches its ceiling in a document with over 1,000 frame callbacks waiting voids the capture as
`framesPiledUp` instead of `ceiling`.

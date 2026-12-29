---
"@a11ign/screenreader-worker": patch
---

A held page's zero-delay run ends: it takes only the zero-delay timers that wait when it starts, so a page that spins on
the clock can no longer keep every later move from starting.

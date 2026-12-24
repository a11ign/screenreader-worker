---
"@a11ign/screenreader-worker": patch
---

With guidepup, the route-change probe recorded `headingBefore` and `headingAfter` as `""` in 0.30.9: it kept
guidepup's live phrase log and read its length after `h` had added to it. It now reads a copy.

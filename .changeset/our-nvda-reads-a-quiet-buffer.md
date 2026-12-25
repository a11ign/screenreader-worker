---
"@a11ign/screenreader-worker": patch
---

An `own` capture waits until the page's buffer has been quiet for 6 s (at most 12 s) before it reads, and before a press waits for a scroll to end (at most 1 s; `ownPressAtOnce` leaves that out). For both backends the `dialogWatch` mark says what scrolled before a dialog opened (A11-969).

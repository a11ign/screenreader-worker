---
"@a11ign/screenreader-worker": minor
---

A Tab walk that still gives stops is no longer failed by the clock: a walk that has ended is recorded, a press that does not answer within 30 s fails the capture (`focus-walk-deadline`), and the hard timeout is 720 s (was 520 s), so a full walk of 150 stops fits after a late start. A client has to wait up to 780 s for an answer (A11-1071).

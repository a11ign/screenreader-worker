---
"@a11ign/screenreader-worker": patch
---

Held timers: a document replaced before it answered a move of its clock kept none of it (`movedMs` 0 where 2000 ms of its callbacks had run). The page now reports the move as it goes, so the `timersHeld` mark keeps `movedMs` and `ranAfterInput` (A11-1012, A11-1014).

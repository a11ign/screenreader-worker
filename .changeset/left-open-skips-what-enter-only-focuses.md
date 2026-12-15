---
"@a11ign/screenreader-worker": patch
---

`observed.focusOrder.leftOpen` no longer names a combo box, edit or tree view item whose activation was only a focus move: NVDA's Enter on these switches to focus mode and clicks nothing. It is left out only when focus then read that control collapsed, so one that opened on focus, or whose focus read failed or landed elsewhere, is still named. `CAPTURE_PROTOCOL_VERSION` stays 25: the record's fields are unchanged, and a v25 record captured before this release can have its `leftOpen` recomputed from `stateChanges` with `leftOpenBeforeWalk`.

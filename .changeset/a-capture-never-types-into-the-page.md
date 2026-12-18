---
"@a11ign/screenreader-worker": minor
---

A capture never types into the page (A11-702). Before each sweep the worker blurs a focused edit field, presses Escape, and asks NVDA for its mode (the browse/focus toggle's own announcement), marking `browseModeCheck`. Before every quick-navigation key it reads where focus is; a sweep that cannot establish browse mode presses nothing and ends `browseModeNotEstablished`. A trusted `input` event on a text field outside a typing window the worker opened (form fill, typing probe, control activation) fails the capture with the new fault `page-typed-into`, which is not recoverable by a retry. Marks: `inputWatch`, `pageTypedInto`. No `CAPTURE_PROTOCOL_VERSION` change.

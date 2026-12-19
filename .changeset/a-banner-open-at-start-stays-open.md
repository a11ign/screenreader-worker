---
"@a11ign/screenreader-worker": patch
---

A modal dialog that was open when the capture began (`dialogAtStart`) stays open for the probes before the Tab walk (A11-724). `focusContext` and `focusReveal` hold back their Escape presses (the anchor's, and `focusReveal`'s two deliberate ones) while the open modal is the recorded one, and mark `focusContextEscapeHeld` / `focusRevealEscapeHeld` with `escapeHeldForDialogAtStart: true`. A dialog a probe opened itself is closed as before. Check B's 18112 had OneTrust's banner open on both passes at the start and gone by the walk on one only, so the passes walked 5 and 150 stops. No change to the budgets, `MAX_TAB_STOPS` or `CAPTURE_PROTOCOL_VERSION`.

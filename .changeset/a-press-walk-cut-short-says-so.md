---
"@a11ign/screenreader-worker": patch
---

A press walk that ends `focusModeStuck`, `browseModeNotEstablished`, `placeLost` or `silent` with a field never offered, or after a field sweep that was itself cut short, now says `observed.stateChanges.failed` (and for the form channels, with `probeForms`), so it does not read as "no control changed" (A11-1219).

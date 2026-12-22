---
"@a11ign/screenreader-worker": minor
---

A page a modal dialog seals (native `showModal()`, or `aria-modal` with every link outside it inert) is now read from inside
the dialog. Nothing in it is pressed: the probes that press a key or a control are not run and say why, and `observed` marks
the evidence with `insideModal`, `complete: false` and `heldBy`. Capture protocol 46.

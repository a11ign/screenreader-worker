---
"@a11ign/screenreader-worker": patch
---

A capture whose page has headings or links (its DOM census) but whose structure sweeps were all skipped (`browseModeNotEstablished`), or whose structure is empty, now fails with the new fault `structure-sweeps-skipped` instead of returning an empty structure that agrees with any other (A11-711; the v0.22.5 gate). Not recoverable by a retry. Mark: `structureSelfCheck`. No `CAPTURE_PROTOCOL_VERSION` change.

---
"@a11ign/screenreader-worker": patch
---

The structure sweeps end on a step plan fixed from the page's census before the first sweep, not on the clock (A11-763). Two passes of one page now read the same rows whatever their pace: a sweep that reaches its plan's cap stops `budget` (recorded incomplete), form-field activations are a count, and the clock stays as a backstop whose overruns the `sweepStepPlan` mark names. A page whose census cannot be read keeps A11-724's time shares. `CAPTURE_PROTOCOL_VERSION` 36 → 37.

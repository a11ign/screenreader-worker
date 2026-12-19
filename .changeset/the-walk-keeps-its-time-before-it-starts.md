---
"@a11ign/screenreader-worker": patch
---

The Tab walk keeps its time against the probes that run before it (A11-710). The structure sweeps now also leave `PRE_WALK_PROBES_RESERVE_MS` (75 s) for `focusContext` and `focusReveal`, and those two probes stop where the walk's own reserve begins (`preWalkProbesDeadline`). Check B on 0.22.7 cut the sweeps on time (309 s) but the two probes then ran for about 65 s, so the walk began at 382 s and the capture ended at 503 s of a 420 s budget. No change to the soft budget, the hard timeout or `MAX_TAB_STOPS`; no `CAPTURE_PROTOCOL_VERSION` change.

---
"@a11ign/screenreader-worker": patch
---

The Tab walk keeps its time against the probes that run before it (A11-724, finishing #145). `preWalkDeadlines` reads one clock once and returns where the sweeps end and where every probe between them and the walk (`focusContext`, `focusReveal`, the post-submit re-read) must stop: a fixed `probesEnd`, the walk's reserve before the capture's deadline (270 s on a 420 s budget), so two probes together cannot cross it. The sweeps leave `PRE_WALK_PROBES_RESERVE_MS` (75 s) for them, and the `sweepReserve` mark gains `probesEndInMs`. No change to the soft budget, the hard timeout or `MAX_TAB_STOPS`; no `CAPTURE_PROTOCOL_VERSION` change.

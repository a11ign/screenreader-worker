---
"@a11ign/screenreader-worker": patch
---

The Tab walk's reload prepares the page as the first load did, and a sweep that changed the page is named (A11-782). On a frozen-page capture the load runs the guard's preparation (network idle, a scroll pass, idle), which takes an infinite feed from 10 results to 20; the reload before the walk loaded and calmed but did not prepare, so 18135's walk began at 10 (`afterReload` 157 against `atLoad` 244) and read `of 10`, then `of 20`. The reload now prepares after it settles and before it calms; a failed preparation is recorded in `walkStartReload.error`, and a capture without `frozenPage` is unchanged. A new `sweepGrowth` mark lists each sweep whose `link` or `tabbable` count differs before and after it. `CAPTURE_PROTOCOL_VERSION` 37 -> 38.

---
"@a11ign/screenreader-worker": minor
---

A capture whose browser ended or stopped answering is no longer answered as a capture (A11-1151). It fails as `browser-lost`,
which the worker takes again once on a new browser. A `browser-crashed` entry of `/health`'s `recentErrors` now also says
`exitCode` (`"0xc0000005"`, or `null`) and `during` (`waiting`, `capture` or `closing`). What a capture records is unchanged.

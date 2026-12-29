---
"@a11ign/screenreader-worker": patch
---

This changes what a capture records. When the press on the followed link, or a read after it, times out or throws, `routeChange` now holds `announced: null` with `error: "not measured: <message>"` and no `navigated`, in place of `announced: ""`, which is what a silent page gives. Titles, headings and `nextFocusAfter` are kept. `observed.routeChange.failed` is now set when the wait asked by `pressEnd: "signals"` reaches its guard too. Capture protocol 67. This release is for trial boxes until the fleet's pin is moved on purpose.

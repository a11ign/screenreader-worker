---
"@a11ign/screenreader-worker": minor
---

A capture reads the whole page before it presses anything: every disclosure, submit, task control and toggle is pressed in a new `press` step, after all sweeps and the Tab walk. `diagnostics.probeOrder` reads `sweep,focus,press` (or `focus,sweep,press`), and `interaction.leftSite.phase` can be `press`. The contents of a panel only a press opens are no longer in the structure lists or the Tab walk; `stateChanges[].after` still says what the press exposed. `observed.postSubmitFields.leftOpen` names every control not shown closed when the fields were read again after a submit. A capture out of time loses presses, not readings, and `observed.routeChange` says when the route-change probe was not run. After a submit the page is loaded again before the route-change probe.

`CAPTURE_PROTOCOL_VERSION` moves from 39 to 40. Captures cached at 39 are not reused. Needs the `@a11ign/evidence` release that knows the `press` step.

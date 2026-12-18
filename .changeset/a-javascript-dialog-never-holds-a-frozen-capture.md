---
"@a11ign/screenreader-worker": patch
---

Frozen-page mode answers every JavaScript dialog the moment it opens (`alert`, `confirm` and `prompt` are accepted, `beforeunload` is dismissed) and marks it `pageJavaScriptDialog` (type, message length, origin, path, answer, phase, frame; never the text). An open dialog stops every CDP evaluate on the page, so a page whose script calls `confirm()` (page 18143's anti-adblock script) used to fail with `CDP: no reply to Runtime.evaluate`. A guard call the page does not answer now fails the capture with the new fault `page-unresponsive` and the cause (`dialog`, `script` with the function and place, `renderer-crashed` or `renderer-unresponsive`), marked `pageUnresponsive`, and the guard marks `frozenPagePhase` as `prepare()` moves through its phases. The guard turns the debugger on so a hung script can be paused and named; a `debugger;` statement is resumed. A capture without `frozenPage` is unchanged. No `CAPTURE_PROTOCOL_VERSION` change.

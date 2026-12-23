---
"@a11ign/screenreader-worker": patch
---

A capture without `frozenPage` now fails at once, with `page-js-dialog`, when the page opens a JavaScript dialog on load. Every cold launch opens `about:blank`, attaches the dialog watch and only then navigates, and NVDA's buffer is refreshed afterwards. A load event that has not come after 30 s is marked `pageLoadTimedOut` and the capture goes on. The blank page is dropped from the window's history. A browser that cannot be navigated fails the capture and is closed. `CAPTURE_PROTOCOL_VERSION` is 49, so cold captures are taken again.

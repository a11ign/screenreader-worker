---
"@a11ign/screenreader-worker": patch
---

A page that opens a JavaScript dialog (`alert`, `confirm`, `prompt`, `beforeunload`) during a capture now fails the capture at once with the new `page-js-dialog` fault, naming the dialog, and records a `jsDialog` diagnostic (A11-737). The dialog is never answered. `CAPTURE_PROTOCOL_VERSION` is 33.

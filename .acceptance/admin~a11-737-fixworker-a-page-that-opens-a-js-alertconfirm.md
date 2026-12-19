Closes A11-737

A page that opens a JavaScript dialog (`alert`, `confirm`, `prompt`, `beforeunload`) during a capture now fails the capture at once with the `page-js-dialog` fault and the reason `page opened a JavaScript <type> dialog: <message>`, records a `jsDialog` mark (type, message, url) in the diagnostics, and never answers the dialog. `CAPTURE_PROTOCOL_VERSION` is 33.

Acceptance:

```bash
# unit, wiring and abandonment tests
node --test src/js-dialog-watch.test.ts src/js-dialog-watch-is-wired.test.ts src/abandoned-capture.test.ts
# a real Chromium on a page that calls confirm() on load: the race fails in under 30 s, naming the dialog, nothing accepted
node --test src/js-dialog-watch-cdp.test.ts
```

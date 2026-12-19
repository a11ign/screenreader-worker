Closes A11-737

A page that opens a JavaScript dialog (`alert`, `confirm`, `prompt`, `beforeunload`) during a capture now fails the capture at once with the `page-js-dialog` fault and the reason `page opened a JavaScript <type> dialog: <message>`, records a `jsDialog` mark (type, message, url) in the diagnostics, and never answers the dialog. `CAPTURE_PROTOCOL_VERSION` is 33.

Acceptance:

```bash
# unit, abandonment and seam-order tests (node --test runs them directly)
node --test src/js-dialog-watch.test.ts src/abandoned-capture.test.ts
# the real openPage / openFrozenPage / captureWithNvda / runCapture wiring (module mocks need rstest)
npx rstest run src/js-dialog-watch-openers.test.ts src/js-dialog-watch-capture-core.test.ts src/js-dialog-watch-run-capture.test.ts
# a real Chromium on a page that calls confirm() on load: the race fails in under 30 s, naming the dialog, nothing accepted
node --test src/js-dialog-watch-cdp.test.ts
# the cold-launch follow-up request exists (it lives outside the repo, in the ticket folder); a pass prints 1
test -s /home/agent/.local/state/agent-org/tickets/A11-737/writer-request.json && grep -c cold-launched /home/agent/.local/state/agent-org/tickets/A11-737/writer-request.json
```

A capture without `frozenPage` opens the browser on `about:blank`, attaches the JavaScript dialog watch, then navigates, so a
dialog opened on load fails the capture with `page-js-dialog` (A11-879). A late load event is marked and tolerated; a browser
that cannot be navigated fails the capture and is closed. The cold-launch tests need Chromium, or they are skipped. No screen
reader runs here: what NVDA reads after the navigation is checked by the after-release smoke.

Acceptance:

```bash
bash -c 'set -euo pipefail; pnpm exec rstest run src/js-dialog-watch src/navigate-acknowledged src/dialog-watch-wiring src/clean-capture'
```

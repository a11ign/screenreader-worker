A capture with `frozenPage` asks the browser to reset its window history once the page has loaded, so the blank page the launch
opened on is gone and a Back control no longer takes the capture off the page (A11-953). A refused reset is marked
`launchPageKeptInHistory` and the capture goes on. `CAPTURE_PROTOCOL_VERSION` is 55. The real-browser test needs Chromium, or it
is skipped. No screen reader and no Edge runs here: that is checked by the after-release smoke.

Acceptance:

```bash
bash -c 'set -euo pipefail; pnpm exec rstest run src/js-dialog-watch-openers src/js-dialog-watch-cold-launch src/dialog-watch-wiring src/frozen-page'
```

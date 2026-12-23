The dialog `runCapture` test waits for the capture's own clean-up to close the browser before it ends, so a fault in that
clean-up fails it every time, not only on a loaded host (A11-894). Test only. It needs Chromium, or the dialog test is skipped.

Acceptance:

```bash
bash -c 'set -euo pipefail; pnpm exec rstest run src/js-dialog-watch-run-capture.test.ts src/taskkill-spawn-failure.test.ts'
```

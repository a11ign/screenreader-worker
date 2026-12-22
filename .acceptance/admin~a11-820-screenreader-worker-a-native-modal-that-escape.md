The three recovery anchors hold Escape for the dialog the capture began in, whatever focus reads (A11-820, step 2 of 3). The capture protocol is 43.

Acceptance:

```bash
bash -c 'set -euo pipefail; pnpm install --frozen-lockfile; pnpm exec rstest run src/start-dialog-recovery.test.ts src/start-dialog-stays-open.test.ts src/pre-walk-dialog-state.test.ts src/foreign-window.test.ts src/stale-screen-reader.test.ts src/dialog-watch-wiring.test.ts src/pre-walk-probes-hold.test.ts src/browse-mode-guard.test.ts'
bash -c 'set -euo pipefail; grep -q "CAPTURE_PROTOCOL_VERSION = 43" src/protocol-version.ts'
```

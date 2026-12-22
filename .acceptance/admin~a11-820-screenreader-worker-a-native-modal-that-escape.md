A modal open as the capture begins stays open while the page is read: the worker's housekeeping Escapes are held for it (A11-820, step 1 of 3). The capture protocol is 42.

Acceptance:

```bash
bash -c 'set -euo pipefail; pnpm install --frozen-lockfile; pnpm exec rstest run src/start-dialog-stays-open.test.ts src/pre-walk-dialog-state.test.ts src/pre-walk-probes-hold.test.ts src/browse-mode-guard.test.ts src/dialog-watch-wiring.test.ts'
bash -c 'set -euo pipefail; grep -q "CAPTURE_PROTOCOL_VERSION = 42" src/protocol-version.ts'
```

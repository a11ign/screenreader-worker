A field focused inside the dialog the capture began in is left for the dialog itself, so the dialog is read (A11-820, step 3 of 3).
The box check of steps 1 and 2 is in `docs/start-dialog-stays-open-a11-820.md`. The capture protocol is 44.

Acceptance:

```bash
bash -c 'set -euo pipefail; pnpm install --frozen-lockfile; pnpm exec rstest run src/focus-restore.test.ts src/start-dialog-stays-open.test.ts src/dialog-watch-wiring.test.ts src/dom-census-expression.test.ts src/browse-mode-guard.test.ts'
bash -c 'set -euo pipefail; grep -q "CAPTURE_PROTOCOL_VERSION = 44" src/protocol-version.ts'
```

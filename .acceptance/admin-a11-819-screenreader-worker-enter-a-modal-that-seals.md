Step 2 of 3 of A11-819: a capture puts focus inside a modal that seals the page before reading it, presses nothing in the
dialog, and says in `observed` that the evidence was read inside it. Capture protocol 46. What NVDA speaks there is checked on
a box in step 3; these tests run the real capture sequence over a fake NVDA and a fake page.

Acceptance:

```bash
bash -c 'set -euo pipefail; pnpm exec rstest run src/sealed-modal-capture.test.ts src/start-dialog-stays-open.test.ts src/start-dialog-recovery.test.ts src/dialog-watch-wiring.test.ts src/pre-walk-dialog-state.test.ts'
```

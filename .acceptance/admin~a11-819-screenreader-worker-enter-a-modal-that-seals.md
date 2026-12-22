Step 3 of A11-819, first pass: the one-box check of 0.27.0 (`docs/sealed-modal-a11-819.md`) and the two defects it found,
a link that ends a page not listed, and a silent NVDA after focus left a text field for the dialog. Capture protocol 47.
The Chromium tests skip, with their reason, where no Chromium starts.

Acceptance:

```bash
bash -c 'set -euo pipefail; pnpm exec rstest run src/sweep-walk-plan.test.ts src/sweep-walk.test.ts src/sweep-first-element.test.ts src/sealed-modal-chromium.test.ts src/dialog-watch-wiring.test.ts; grep -q "The box check did not pass" docs/sealed-modal-a11-819.md'
```

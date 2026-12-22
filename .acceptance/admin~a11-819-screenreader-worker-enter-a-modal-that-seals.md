Step 1 of 3 of A11-819: the sealing rule in one place, the entry that puts focus inside a modal that seals the page
(`enterSealedModal`, not yet used by a capture), and the Escape hold for a capture that entered one. Also: an inert
`aria-modal` element is no longer read as the open modal. The Chromium tests skip, with their reason, where no Chromium starts.

Acceptance:

```bash
bash -c 'set -euo pipefail; pnpm exec rstest run src/sealed-modal-chromium.test.ts src/dialog-at-start.test.ts src/pre-walk-dialog-state.test.ts src/dom-census-expression.test.ts src/focus-restore.test.ts'
```

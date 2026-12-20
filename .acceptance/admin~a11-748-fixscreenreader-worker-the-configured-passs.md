# A11-748: the configured pass keeps open the panel `open:` showed

The configured pass anchors with Escape only when focus is not `clear` (the browse-mode guard's rule), and marks every anchor `configuredEscape` `{ where, verdict, sent }`. Fixtures for a real-NVDA measurement are in `src/fixtures/escape-closes-panel/`.

Acceptance:
```bash
pnpm exec rstest run src/configured-form-keeps-the-panel-open.test.ts src/configured-form-opens-first.test.ts src/configured-form-fills-behind-a-disclosure.test.ts src/configured-form-presses-nothing-in-the-sweep.test.ts src/browse-mode-guard.test.ts src/probe-browse-mode-restore.test.ts
pnpm run typecheck
pnpm exec eslint src/capture-probes.ts src/configured-form-keeps-the-panel-open.test.ts
```

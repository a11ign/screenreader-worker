A11-1116, step 1 of 2: our own reader's mode question and Control's `cancel` end on what NVDA says, not on a time. The
tests use a made-up NVDA; the proof on a box is step 2, against captures made before this change.

Acceptance:

```bash
pnpm exec rstest run src/own-nvda src/browse-mode-proof.test.ts src/browse-buffer-refresh.test.ts src/refresh-key-wiring.test.ts src/read-in-browse-mode.test.ts src/browse-mode-guard.test.ts src/document-focus.test.ts src/route-document.test.ts
pnpm run typecheck
```

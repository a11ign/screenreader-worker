A modal open when the capture began stays open through `focusContext` and `focusReveal`: their Escape presses are held back while it is the recorded `dialogAtStart`, a dialog a probe opened is still closed, and the probe says it held back (A11-724, step 2 of 3). The hard-timeout answer's marks are pinned as they already are.

Acceptance:

```bash
pnpm install --frozen-lockfile
pnpm exec rstest run src/pre-walk-dialog-state.test.ts src/hard-timeout-diagnostics.test.ts src/tab-walk-run.test.ts src/code-version.test.ts
pnpm run typecheck
pnpm run lint
```

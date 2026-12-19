The Tab walk ends on the page or at its cap, never on the clock (A11-710, step 2 of 2): `runTabWalk` ends at cycle, cap, stall, a confirmed left-page, silence or a lost browser; reaching its safety limit throws `focus-walk-deadline`; the walk's time is reserved from the structure sweeps; an early CDP left-page is retried once.

Acceptance:

```bash
pnpm install --frozen-lockfile
pnpm exec rstest run src/tab-walk-run.test.ts src/tab-walk.test.ts src/focus-walk-document.test.ts src/worker-recovery.test.ts src/clean-capture.test.ts src/tab-probe-start-position.test.ts
pnpm run typecheck
pnpm run lint
```

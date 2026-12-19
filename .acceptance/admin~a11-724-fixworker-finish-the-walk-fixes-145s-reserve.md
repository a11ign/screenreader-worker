Every probe between the structure sweeps and the Tab walk (focusContext, focusReveal, the post-submit re-read) stops at one `probesEnd`, computed once by `preWalkDeadlines`, so two probes together cannot cross the walk's reserve (A11-724, step 1 of 3). Budgets and `MAX_TAB_STOPS` are unchanged.

Acceptance:

```bash
pnpm install --frozen-lockfile
pnpm exec rstest run src/tab-walk-run.test.ts src/tab-walk.test.ts src/focus-walk-document.test.ts src/worker-recovery.test.ts src/clean-capture.test.ts src/tab-probe-start-position.test.ts
pnpm run typecheck
pnpm run lint
```

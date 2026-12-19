Refs A11-710

The structure sweeps now leave the walk's reserve plus 75 s for the two probes that run between them and the walk, and those probes get the walk's reserve as their deadline, so the walk begins with its time. Budgets and `MAX_TAB_STOPS` are unchanged.

Acceptance:

```bash
pnpm exec rstest run src/tab-walk-run.test.ts
pnpm run typecheck
```

The heading, form field, graphic and link sweeps start at the document's end and walk backwards once, with a tail check (or a walk from the top when capped) instead of the whole page again; a first-step silence is retried once after Escape (A11-695).

Acceptance:
```bash
pnpm exec rstest run src/sweep-walk-plan.test.ts src/sweep-walk.test.ts scripts/sweep-time-report.test.ts src/worker-files.test.ts src/sweep-step.test.ts
node scripts/sweep-time-report.ts <fetched job dir> --model
```
Pass: every test passes; the report prints sweep time, stop counts and the six pages per pass.

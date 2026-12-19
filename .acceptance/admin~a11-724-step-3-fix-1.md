The structure sweeps run heading, landmark, link, formField, list, frame, graphic, each with its own share of the sweep budget, so none can end on the deadline with nothing found because an earlier one spent it; and the Tab walk starts at the document on every pass, never inside an open modal (A11-724, step 3 of 3, fix round 1).

Acceptance:

```bash
pnpm install --frozen-lockfile
pnpm exec rstest run src/sweep-budget.test.ts src/focus-reset-document-start.test.ts src/dialog-at-start-wiring.test.ts src/dialog-at-start-cdp.test.ts src/off-origin-activation.test.ts src/sweep-observation.test.ts src/tab-walk-run.test.ts src/code-version.test.ts
pnpm run typecheck
pnpm run lint
```

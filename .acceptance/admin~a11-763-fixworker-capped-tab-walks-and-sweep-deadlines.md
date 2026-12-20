Refs A11-763

Step 1 of 2 (screenreader-worker): the structure sweeps end on a step plan fixed from the page's census before the first sweep, not on the clock. Two passes of one page with the same census get the same caps, so they read the same rows whatever their pace. A sweep that reaches its cap stops `budget` and is recorded incomplete; form-field activations are a count; the clock stays as a backstop and a `sweepStepPlan` mark names the types that still reached it. A page with no readable census keeps A11-724's time shares. `CAPTURE_PROTOCOL_VERSION` 36 -> 37.

Acceptance:

```bash
pnpm install --frozen-lockfile
pnpm run typecheck
# the plan's determinism, water-filling, tabbable demand, activation weighting and the null-census fallback
pnpm exec rstest run src/sweep-budget.test.ts
# a direction ends on its cap as `budget`, two paces read the same rows, the backstop still records `deadline`
pnpm exec rstest run src/sweep-step-plan-wiring.test.ts src/sweep-step.test.ts
grep -q 'CAPTURE_PROTOCOL_VERSION = 37' src/protocol-version.ts
```

Region: besides the five plan paths, the diff touches the changeset, this file, and five test files whose source-text or protocol assertions follow the renamed call sites and protocol 37 (dialog-watch-wiring, focus-in-frame, per-sweep-fingerprint, sweep-scope, sweep-step); each has an Outside-Region line in the PR body.

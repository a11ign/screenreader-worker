# A probe that fails on a page whose text never rests says so, and our reader types and operates controls there (A11-1122, step 1 of 4)

- Our reader takes a key's own speech on a page with an endless live region, and does not wait for silence before Enter.
- A walk that ends on an error keeps it, `observed` says `failed`, and no skipped budget is claimed for fields never reached.
- The box proof is step 4, not this pull request. The `checks` job runs the real-Chromium test.

Acceptance:

```bash
pnpm exec tsc --noEmit && pnpm exec rstest run src/own-nvda/session.test.ts src/walk-errors.test.ts src/live-text-chromium.test.ts src/press-last.test.ts src/sweep-step-plan-wiring.test.ts
```

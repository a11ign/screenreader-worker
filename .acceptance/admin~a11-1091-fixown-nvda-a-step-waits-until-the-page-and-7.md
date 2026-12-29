# The last box run of the caught-up rule, and what it showed (A11-1091, step 3 of 3)

- `docs/page-caught-up-a11-1091.md` records the run on worker 0.38.2: every page takes less than guidepup, and 18180 misses no link.
- No code changes. The block below runs the rule's tests, the generated pages the ticket names among them.

Needs a Chromium (`pnpm exec playwright install chromium`); without one those tests skip and say so.

Acceptance:

```bash
pnpm exec tsc --noEmit && pnpm exec rstest run src/page-caught-up src/own-nvda/session.test.ts
```

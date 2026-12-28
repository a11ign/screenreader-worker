# A key of our reader waits until the page near it, and NVDA's buffer, have caught up (A11-1091, step 2 of 3)

- Before each key of our NVDA the page is asked what changed; where it changed near what the key reads, the key waits until it has stopped.
- After a load or a reload the whole page must be loaded and quiet, with the focus object standing still.
- A still page is not waited for, and NVDA is not asked about it. A page that never stops costs a bound, which is recorded.
- `ownCatchUp: false` leaves the waits out, for measuring. The add-on build of run 52333225670 is needed. Capture protocol 66.
- The generated pages need a Chromium (`pnpm exec playwright install chromium`); without one those tests skip and say so.

Acceptance:

```bash
pnpm exec tsc --noEmit && pnpm exec rstest run src/page-changes.test.ts src/page-caught-up.test.ts src/page-caught-up-chromium.test.ts src/own-nvda src/screen-reader-backend src/own-nvda-build.test.ts src/press-end-request.test.ts src/press-last.test.ts
```

Refs A11-661

A capture records the page's document height, scroll position and link count before and after the structure sweep, as one `sweepPageExtent` diagnostics mark (`src/sweep-page-extent.ts`, read in `runSweep`). The link count shares one definition with the DOM census. Readings only; no protocol bump.

Acceptance:

```bash
set -e
pnpm install --frozen-lockfile
node --test src/sweep-page-extent.test.ts
pnpm run typecheck
```

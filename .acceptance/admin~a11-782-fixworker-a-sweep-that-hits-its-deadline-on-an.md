Closes A11-782

The Tab walk's reload prepares the page as the first load did (a frozen-page capture's scroll pass takes 18135's feed from 10 results to 20, and the reload used to leave it at 10), and a `sweepGrowth` mark names each sweep that changed the page's `link` or `tabbable` count. `CAPTURE_PROTOCOL_VERSION` 37 -> 38. These prove the page's state, not NVDA's speech.

Acceptance:

```bash
pnpm install --frozen-lockfile
pnpm run typecheck
# the reload's order is navigate, settle, prepare, calm; a throwing prepare is recorded; equal counts never prepare; no guard is a no-op
pnpm exec rstest run src/walk-start-reload.test.ts
# 18135's counts name `link` alone; no change is []; growth in the last sweep is seen; an unreadable census is null
pnpm exec rstest run src/sweep-growth.test.ts
# a real Chromium and the real frozen guard: 10 -> 20 on prepare, 10 after a bare reload, 20 after a reload and prepare (skips with its reason without Chromium)
pnpm exec rstest run src/frozen-page-feed-chromium.test.ts
grep -q 'CAPTURE_PROTOCOL_VERSION = 38' src/protocol-version.ts
```

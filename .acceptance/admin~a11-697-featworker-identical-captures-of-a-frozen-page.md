# A11-697: frozen-page mode

A capture request with `frozenPage` blocks and records every request outside the page's own host, fixes `Date` and
randomness before the page's scripts run, forces the clean start, and prepares lazy content (network idle, scroll
pass) before the first read. Without it a capture is unchanged. Two runs of one frozen page through the guard give the
same page text, the same blocked list and the lazy section loaded (real Chromium).

Acceptance:
```bash
pnpm install --frozen-lockfile
pnpm exec rstest run src/frozen-page.test.ts src/frozen-page-cdp.test.ts src/browser-args.test.ts src/code-version.test.ts
pnpm run typecheck
pnpm run lint
```

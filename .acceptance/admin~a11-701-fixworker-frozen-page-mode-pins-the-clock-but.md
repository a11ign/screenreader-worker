# A11-701: frozen-page mode holds the page's clock

Frozen-page mode now holds the page's virtual time from commit, settles it deterministically, runs rAF on timers, grants a fixed amount of time per NVDA input, and ends the focus walk on its stop count. Captures without `frozenPage` are unchanged.

Acceptance:
```bash
pnpm install --frozen-lockfile
pnpm exec playwright install chromium-headless-shell
node --test src/frozen-time.test.ts src/frozen-page.test.ts src/frozen-time-cdp.test.ts src/frozen-page-cdp.test.ts
```

A pass: every test passes and `frozen-time-cdp.test.ts` and `frozen-page-cdp.test.ts` RAN (their tests are listed with a duration, not skipped).

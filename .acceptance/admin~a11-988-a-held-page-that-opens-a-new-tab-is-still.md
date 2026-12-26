# A11-988: a hidden held page's move is paid without frames, and a ceiling says why

With `frozenPage.holdTimers`, a move on a hidden document waits for one real task, not for a frame or a real timer, also
when the page is hidden during the move. The `timersHeld` mark gets `ceilings` (path, input, why, real time, hidden) when
a move reached its ceiling. A visible page's move and the option off are what they were. The hidden-page tests need
Playwright's full Chromium and skip with their reason without it.

Acceptance:

```bash
pnpm exec rstest run src/held-timers.test.ts src/held-timers-cdp.test.ts src/page-clock-session.test.ts src/frozen-page.test.ts src/frozen-page-cdp.test.ts
pnpm run typecheck
```

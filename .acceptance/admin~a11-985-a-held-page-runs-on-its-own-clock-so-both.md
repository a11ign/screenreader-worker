# A11-985: a held page runs on a clock of its own

With `frozenPage.holdTimers`, the page's timers, frames, `Date` and `performance.now` stand still until the worker moves
them: a fixed amount before the reading and for each input. Off by default: the prelude and the guard's calls are what
they were. The real-Chromium tests skip with their reason where no Chromium starts.

Acceptance:

```bash
pnpm exec rstest run src/held-timers.test.ts src/held-timers-cdp.test.ts src/page-clock-session.test.ts src/frozen-page.test.ts src/frozen-page-cdp.test.ts src/form-input-census.test.ts
pnpm run typecheck
```

# A11-974 step 1: `frozenPage.holdTimers` holds a frozen page's script timers, for experiments

Off by default: the prelude and the guard's calls are what they were. On, each timer family gets 2 s of page time and is
then parked, for both backends alike, and a `timersHeld` mark says what was held and what still changed. The real-Chromium
tests skip with their reason where no Chromium starts.

Acceptance:

```bash
pnpm exec rstest run src/held-timers.test.ts src/held-timers-cdp.test.ts src/frozen-page.test.ts src/frozen-page-cdp.test.ts src/form-input-census.test.ts
pnpm run typecheck
```

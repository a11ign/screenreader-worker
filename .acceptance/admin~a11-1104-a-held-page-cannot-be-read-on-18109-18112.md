# A held page's move no longer waits on a frame that cannot answer (A11-1104, step 1 of 2)

- A frame Chromium does not render, or whose scripts cannot run, no longer ends a held page's moves at their ceiling.
- A preparation starts the change watch again, `keptChanging` is judged for each document, an input's ceiling is 5 s, and a held key call is given at least 17 s.
- The browser tests need a Chromium (`pnpm exec playwright install chromium`); without one they skip and say so.

Acceptance:

```bash
pnpm exec tsc --noEmit && pnpm exec rstest run src/held-timers src/page-clock-session src/held-activation
```

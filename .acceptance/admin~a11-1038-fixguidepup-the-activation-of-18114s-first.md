# A11-1038: the Enter on a held page gets the time its page clock takes

On a held page `nvda.act()` also waits for the page clock's moves, so its 5 s bound now grows to 10 s, and a configured
fill's Enter and Space grow from 6 s to 11 s. On a free page each stays as it was. The tests drive the real route-change and disclosure probes with a fake reader whose Enter is said to take a
given time.

Acceptance:

```bash
pnpm exec rstest run src/held-activation-bound src/page-clock-session src/configured-walk-leaves-focus-mode
pnpm run typecheck
```

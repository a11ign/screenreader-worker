Our NVDA now brings itself to silence before `act()` presses Enter, as guidepup does before every key, and logs the Enter's
first phrase only if it came within 500 ms of the key. `src/own-nvda/activation-replay.test.ts` replays the five pages of
A11-1005 whose `announced` differed and gives guidepup's words; `docs/activation-a11-1012.md` states both rules from both
codes. NVDA is faked: whether it answers in that order after a Control press is what the After-merge captures test.

Acceptance:

```bash
pnpm exec rstest run src/own-nvda src/route-document.test.ts
pnpm exec tsc --noEmit
pnpm exec eslint src/own-nvda src/route-document.test.ts
```

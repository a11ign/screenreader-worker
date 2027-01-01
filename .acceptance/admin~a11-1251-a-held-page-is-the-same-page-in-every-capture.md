# One frame of a held page is one pass (A11-1251)

- With `frozenPage.holdTimers`, the frame callbacks that are due run in one pass, in the order asked, with one timestamp, so a page whose own tasks keep asking for frames is no longer void as `framesPiledUp` for that alone.
- 18116's two trees over reloads are left, with their cause and counts in `docs/held-frames-a11-1251.md`.
- The browser tests need a Chromium (`pnpm exec playwright install chromium`); without one they skip and say so.

Acceptance:

```bash
pnpm exec tsc --noEmit && pnpm exec rstest run src/held-timers src/page-clock-session src/held-activation
```

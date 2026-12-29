# The seven held pages on the boxes, and a zero-delay run that ends (A11-1104, step 2 of 2)

- A held page's zero-delay run takes only what is due when it starts, so a page that spins on the clock no longer keeps every later move from starting.
- A move that reaches its ceiling with over 1,000 frame callbacks waiting voids the capture as `framesPiledUp`, not `ceiling`.
- `docs/held-frames-a11-1104.md` records the seven pages on the boxes: 12 of 14 page and reader pairs are read, 18121 is not.
- The browser tests need a Chromium (`pnpm exec playwright install chromium`); without one they skip and say so.

Acceptance:

```bash
pnpm exec tsc --noEmit && pnpm exec rstest run src/held-timers src/page-clock-session src/held-activation
```

Refs A11-707

Step 1 of 2 (screenreader-worker): frozen-page mode renders frames while the page's clock is held. Since 0.22.0 (#135) a held page made no frames, so the screen reader and the focus report never saw the page: every smoke capture failed with `reportFocus timed out` or `NVDA read ""`. A pump (`src/frozen-frames.ts`, started and stopped in `capture-core.ts`'s frozen-time hold) asks for one one-pixel frame every 100 ms of wall time on its own CDP socket; a frame moves no virtual time. `CLAUDE.md` gains the one-box smoke rule for timing changes.

Acceptance:

```bash
pnpm run typecheck
pnpm exec rstest run src/frozen-frames.test.ts src/frozen-hold.test.ts src/frozen-time-cdp.test.ts
pnpm run lint
```

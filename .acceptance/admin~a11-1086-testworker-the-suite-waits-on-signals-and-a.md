# The tests wait on a stand-in clock and on signals, not on real seconds

Step 1 of 2 of A11-1086. Tests only; nothing shipped changes.

- The tests whose screen reader and browser are fakes run on a stand-in clock (`src/stand-in-clock.ts`).
- The bounds in the Chromium files are waited out on that clock, or through the code's own seam, at their real values.
- `held-timers-cdp.test.ts` is three files with the same tests.

Acceptance:

```bash
pnpm exec tsc --noEmit && pnpm exec rstest run src/stand-in-clock.test.ts src/js-dialog-chromium-harness.test.ts src/start-waits.test.ts src/clean-start.test.ts src/guidepup-lifecycle.test.ts src/press-last.test.ts src/sealed-modal-capture.test.ts src/start-dialog-stays-open.test.ts src/js-dialog-watch-cold-launch.test.ts src/empty-after-reload-chromium.test.ts
```

Step 2 of A11-1302: the two real-browser tests that failed once by chance now say why. Neither is called mended, as neither failure
was made to happen by chance again. The sizes read on two boxes are in `docs/window-size-a11-1262.md`.

Acceptance:

```bash
pnpm exec eslint .
pnpm exec rstest run src/js-dialog-chromium-harness.test.ts src/edge-freeze-chromium.test.ts src/dialog-watch-capture-chromium.test.ts
```

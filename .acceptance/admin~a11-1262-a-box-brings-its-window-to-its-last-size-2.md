# The window has its last size before the page is opened: the box results

Step 2 of 2. `docs/window-size-a11-1262.md` records what two boxes showed on 0.51.0: one size per document and no `resize`,
NVDA's focus, the time against 0.50.1, and the one-box smoke. No code changes. The box jobs cannot be run again from a
checkout; the block runs the tests that hold the behaviour they showed.

Acceptance:

```bash
npx rstest run src/capture-window.test.ts src/capture-window-chromium.test.ts src/capture-window-capture.test.ts src/js-dialog-watch-openers.test.ts src/clean-start.test.ts
```

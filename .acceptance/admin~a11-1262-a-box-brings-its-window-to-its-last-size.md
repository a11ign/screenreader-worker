# The window has its last size before the page is opened

The worker maximises the browser's window and moves it off `about:blank` to `data:text/html,` before the page is asked for, waits
for that to come to rest, and marks `windowSized`, `viewportAtEnd` and `viewportChanged`. Protocol 73.

Step 1 of 2. Unchecked until a release is on a box: Edge's own sizes, NVDA's focus, the time taken and the release gate.

Acceptance:

```bash
npx rstest run src/capture-window.test.ts src/capture-window-chromium.test.ts src/capture-window-capture.test.ts src/js-dialog-watch-openers.test.ts src/clean-start.test.ts
```

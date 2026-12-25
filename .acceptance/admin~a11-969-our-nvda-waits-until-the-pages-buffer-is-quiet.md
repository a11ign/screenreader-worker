# A11-969 step 2: the wait for a quiet buffer, the scroll log and the rest before a press

Our NVDA's capture waits for the page's buffer to be quiet (6 s, at most 12 s) between the buffer refresh and Control+Home,
and lets a scroll end before a press. The `dialogWatch` mark says what scrolled before a dialog. guidepup gets no wait, no
rest and no new key. The Chromium file skips where no Chromium is.

Acceptance:

```bash
pnpm exec rstest run src/buffer-quiet.test.ts src/press-rest.test.ts src/press-last.test.ts src/dialog-watch-chromium.test.ts src/screen-reader-backend-request.test.ts src/screen-reader-backend.test.ts src/own-nvda
pnpm run typecheck
```

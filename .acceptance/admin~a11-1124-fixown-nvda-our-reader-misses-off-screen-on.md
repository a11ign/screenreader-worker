# The missing "off screen" on 18633 was the page standing differently, so the wait is taken out (A11-1124, step 2 of 2)

- `ownFocusPlace: "wait"` is gone (a 400). `"off"` (default) and `"record"` stay, and with the field absent no key, wait or word changes.
- `src/fixtures/focus-place/keyed-slider.html` holds the rule: a slider that follows the focus only for a Tab whose `code` is `"Tab"`.
- Measured on boxes and written in `docs/focus-place-a11-1124.md`. The `browser-tests` job runs the real-Chromium test.

Acceptance:

```bash
pnpm exec tsc --noEmit && pnpm exec rstest run src/focus-place.test.ts src/focus-place-chromium.test.ts src/own-nvda/session.test.ts src/screen-reader-backend.test.ts src/screen-reader-backend-request.test.ts src/clean-capture.test.ts src/read-through-uia-capture.test.ts
```

# NVDA+Tab can wait for the browser's tree to have the focus where the page drew it (A11-1124, step 1 of 2)

- `ownFocusPlace` (`"off"` by default, `"record"`, `"wait"`) on a request read by our NVDA. With it absent no key, wait or word changes.
- Both readers record where the focus stood after each Tab (`scrollSettle.places`).
- No speech claim: the box measurement and the choice of default are step 2. The `checks` job runs the real-Chromium test.

Acceptance:

```bash
pnpm exec tsc --noEmit && pnpm exec rstest run src/focus-place.test.ts src/focus-place-chromium.test.ts src/own-nvda/session.test.ts src/screen-reader-backend.test.ts src/screen-reader-backend-request.test.ts src/clean-capture.test.ts
```

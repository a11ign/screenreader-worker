# A11-1275, step 1 of 2: name the Tab stop inside a frame

The focus identity follows the focus into every frame, so a walk after a reload whose first stop is in a cross-origin frame,
or in a frame inside a closed shadow root, confirms its start. Capture protocol 77. Edge and NVDA are read in step 2.

The Chromium tests need the full Chromium of Playwright; without it they skip and say so.

Acceptance:
```bash
pnpm exec rstest run src/focused-identity.test.ts src/tab-walk-in-frame-chromium.test.ts src/tab-walk.test.ts src/dialog-watch-wiring.test.ts src/frozen-page.test.ts
```

# One way back to browse mode after every probe, also from a frame with no buffer (A11-1112, step 1)

The shared restore brings the page to the front, takes the focus out of a frame, and only then leaves focus mode or,
where our NVDA has no mode, presses NVDA+Space once. Browse mode is not proven while a frame has the focus. The probes
that only anchored prove it too when the page does not hold the keyboard or a frame has the focus. An NVDA+F5 that
reloaded the page is no answer. `browseModeWayBack: "toggle"` (our NVDA only) is for step 2's box check. No NVDA ran
these changes: the boxes are step 2.

Acceptance:

```bash
pnpm exec rstest run src/browse-mode-proof src/start-dialog-stays-open src/screen-reader-backend-request src/press-last src/elements-list src/focus-left-in-frame-chromium
pnpm run typecheck
```

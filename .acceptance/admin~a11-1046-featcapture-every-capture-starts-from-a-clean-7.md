# A11-1046, step 4 of 4: one page load fewer after a Tab walk that left the page

The window is brought to the front before the page is loaded again, so `focusContext` starts on that load in a capture's
own window. `docs/clean-start-a11-1046.md` says where each slower page's seconds go. Unchecked on a box: that the
keyboard stays with the page through the load.

Acceptance:

```bash
pnpm exec rstest run src/press-last.test.ts src/walk-start-reload.test.ts src/dialog-watch-wiring.test.ts src/frozen-page.test.ts
pnpm run typecheck
```

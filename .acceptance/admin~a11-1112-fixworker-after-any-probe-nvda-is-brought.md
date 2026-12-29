# One way back to browse mode: what the boxes showed, and the measuring field removed (A11-1112, step 2)

Removes `browseModeWayBack` and records the box captures in `docs/focus-left-in-frame-a11-1112.md`. The order of step 1
is kept: the frame is left first.

Acceptance:

```bash
pnpm exec rstest run src/browse-mode-proof src/start-dialog-stays-open src/screen-reader-backend-request
pnpm run typecheck
```

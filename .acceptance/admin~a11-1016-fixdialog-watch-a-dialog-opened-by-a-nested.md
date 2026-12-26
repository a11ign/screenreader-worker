# A11-1016: a late "swap" of a frame no longer erases its new document from the dialog watch

A frame moving to another process is reported by both processes, in no fixed order. A "swap" arriving last forgot the new
process's document, so its dialog was dropped with `failed: 0`. The swap now forgets only the old process's document, and what
could not be watched is counted in the frame report.

The tests force the late order in a real Chromium (they skip where none is installed) and with a fake DevTools session.

Acceptance:

```bash
pnpm exec rstest run dialog-frame-watch dialog-watch
pnpm run typecheck
```

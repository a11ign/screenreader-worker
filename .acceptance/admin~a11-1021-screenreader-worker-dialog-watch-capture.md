# A11-1021: a slow reply no longer moves a dialog's time

The worker converted the page's times from the moment the reply arrived, so a late reply dated a dialog late and could give
it the next Tab press's `step`. It now measures the offset between the two clocks (the shortest of five round trips) and
converts with that. The test walk also waits 250 ms after the dialog before its fourth press.

The tests run in a real Chromium and skip where none is installed.

Acceptance:

```bash
pnpm exec rstest run src/dialog-watch src/dialog-frame-watch src/held-timers
pnpm run typecheck
```

# A11-1140: a frame dialog's time no longer depends on how late its report arrives

A frame's report was dated by when it reached the worker. Each document's clock offset is now measured at its first report,
and the page's own time of the change is used, never later than the arrival. A report that says a frame was shown or hidden
now carries the page's time too.

The Chromium tests hold every report back for 400 ms. They skip where no Chromium is installed.

Acceptance:

```bash
pnpm exec rstest run src/dialog-watch src/dialog-frame-watch src/held-timers
pnpm run typecheck
```

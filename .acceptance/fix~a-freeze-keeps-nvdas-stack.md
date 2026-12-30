# A freeze keeps NVDA's own stack

When a capture's Edge is found frozen, the `edgeFrozen` mark holds what NVDA's watchdog last logged of its threads: module, line and function names, the 30 innermost frames of each thread, at most 24 threads. No source line and no path leaves the log. A log that is missing, tells of no freeze or cannot be read is said as such, and the capture fails as `edge-frozen` as before.

The form of the log is read from NVDA 2026.3.2's source (`watchdog.py`, `logHandler.py`). No freeze has been recorded with this change yet: they cannot be made on request.

`page-timeline-chromium.test.ts` waits for the page's own log between its steps, in place of fixed pauses. It needs a Chromium and skips without one.

Acceptance:

```bash
npx rstest run src/nvda-frozen-stack.test.ts src/edge-freeze.test.ts
```

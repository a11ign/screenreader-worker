A `pageTimeline` request may name a window of capture marks; each `rendererMemory` mark says what the worker's node process holds; a frozen page's idle wait leaves out `blob:`, `data:` and `about:` requests; the `browseBufferFresh` mark no longer claims a new window. `docs/waits-and-marks-a11-1245.md` says what is left of the ticket's other parts and why.

Acceptance:

```bash
set -euo pipefail
pnpm exec eslint . --pass-on-unpruned-suppressions
pnpm exec rstest run src/frozen-page.test.ts src/refresh-key-wiring.test.ts src/renderer-watchdog.test.ts src/page-timeline/page-timeline-window.test.ts src/page-timeline/page-timeline-request.test.ts src/page-timeline/page-timeline.test.ts src/page-timeline/page-timeline-chromium.test.ts
```

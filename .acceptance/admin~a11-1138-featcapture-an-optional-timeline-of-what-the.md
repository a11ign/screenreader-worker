# An optional timeline of what the page did (A11-1138, step 1 of 2)

A request with `pageTimeline: true` records what the page did (keys, focus, listeners, media, timers and changes, pointer
events) on the clock of the capture's keys. Off unless asked, refused beside `auth`, and for finding causes only. The
record and what it cannot see are in `docs/page-timeline-a11-1138.md`. The Chromium tests need Playwright's Chromium, which
CI's `browser-tests` job installs.

Acceptance:

```bash
pnpm exec tsc --noEmit && pnpm exec rstest run src/page-timeline/page-timeline.test.ts src/page-timeline/page-timeline-capture.test.ts src/page-timeline/page-timeline-request.test.ts src/page-timeline/page-timeline-chromium.test.ts src/page-timeline/page-timeline-open-chromium.test.ts
```

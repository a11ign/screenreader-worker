# A11-1120: a page that never answers while it loads is refused as page-never-answered

A renderer that crashes during a load (`Inspector.targetCrashed`) ends it at once; a load with no load event and no reply to
the read of the page ends after 35 s. Both are `page-never-answered`, tried once more. No fleet job. The Chromium tests need
a Chromium, and say so when they skip.

Acceptance:

```bash
pnpm exec rstest run src/page-never-answered-chromium src/navigate-acknowledged src/walk-start-reload src/worker-recovery src/page-content-chromium src/page-not-read
pnpm run typecheck
```

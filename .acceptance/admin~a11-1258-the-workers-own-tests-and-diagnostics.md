# The worker keeps an importer's error, ends a wholly received request, and records the buffer behind a line

Step 1 of 4 of A11-1258. The fatal-error handler is the entry point's alone; a frozen page's idle wait ends on a request
whose `Content-Length` has all come; `box-errors.json` is ignored; and `ownTreeRecording: true` records NVDA's buffer,
which `scripts/last-line-nodes.ts` reads. The option is unchecked on a box until a release is on one.

Acceptance:

```bash
npx rstest run src/server-entry.test.ts src/frozen-page.test.ts scripts/test-log-location.test.ts scripts/last-line-nodes.test.ts src/screen-reader-backend-request.test.ts src/prepared-start.test.ts src/clean-start.test.ts src/start-timing-capture.test.ts src/own-nvda/lifecycle.test.ts src/request-fields.test.ts src/page-clock-session.test.ts src/own-nvda/session.test.ts src/js-dialog-watch-cold-launch.test.ts
```

A frozen page's idle wait stops counting an answered `fetch` once nothing of its answer has come for 500 ms, so a body the
page does not read no longer runs the wait to its 10 s limit. A body the page does read, with parts 700 ms apart, is
still waited for. The `frozenPage` mark's `idle` says how many fetches were left out (`unread`).

Three of the four tests in `unread-body-chromium.test.ts` fail on `main` with `timedOut: true`. That file skips, and says
so, where no Chromium can be driven.

Acceptance:

```bash
set -euo pipefail
pnpm exec rstest run src/unread-body src/frozen-page src/held-timers
pnpm run build
pnpm run typecheck
pnpm run lint
```

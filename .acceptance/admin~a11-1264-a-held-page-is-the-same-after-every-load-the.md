A held page's clock waits for what the page is loading, up to 10 s a load and 10 s in all for one preparation or input
(A11-1264). The browser tests skip, with their reason, where no Chromium starts. Nothing here runs NVDA.

Acceptance:

```bash
set -euo pipefail
pnpm run build
pnpm run lint
pnpm run typecheck
pnpm exec rstest run src/held-timers-loads.test.ts src/held-timers-cdp-loads.test.ts src/held-timers.test.ts src/page-clock-session.test.ts src/held-timers-cdp.test.ts src/code-version.test.ts
```

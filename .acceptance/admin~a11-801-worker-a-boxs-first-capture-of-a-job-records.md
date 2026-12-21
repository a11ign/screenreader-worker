A kept, stale NVDA that names `Taskbar` or `Program Manager` while the page's window is in front is replaced once before the title is read, and a retried capture's failed attempt is kept under `earlierAttempts` instead of `diagnostics` (A11-801, step 1 of 3).

Acceptance:

```bash
bash -c 'set -euo pipefail; pnpm run typecheck; pnpm exec rstest run src/stale-screen-reader.test.ts src/earlier-attempts.test.ts src/earlier-attempts-wired.test.ts src/foreign-window.test.ts'
```

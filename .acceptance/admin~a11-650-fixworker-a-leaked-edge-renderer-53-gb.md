The worker guards its capture browser's memory (A11-650). After every capture it closes the capture's tabs and ends the
browser if a capture-profile process is over the renderer limit or the capture was abandoned; a watchdog fails a capture
`renderer-over-limit` mid-flight; `/health` reports `checks.freeMemory` and the worker recovers, then answers 503
`low-memory`, below the floor. What a real Edge does on a guest is unchecked here: it needs the released worker on a box
(the fixture's `reproduced` stays null until then).

Acceptance:

```bash
pnpm install --frozen-lockfile
pnpm run build
# Fix 1 (after every capture), Fix 2 (readiness and recovery), Fix 3 (watchdog), and the reader under them
pnpm exec rstest run src/browser-memory.test.ts src/after-capture-cleanup.test.ts src/memory-readiness.test.ts src/renderer-watchdog.test.ts src/health-does-not-shell-out.test.ts src/code-version.test.ts
pnpm run lint
pnpm run typecheck
```

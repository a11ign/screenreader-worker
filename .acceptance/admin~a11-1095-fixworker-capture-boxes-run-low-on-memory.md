# A11-1095, step 1: each capture's record says what held the box's memory

A `boxMemory` mark says what was free when a capture started. Each `rendererMemory` mark adds `freeMb`, the 6 largest
programs, Edge, NVDA and node, and the sum of all programs. `/health.browserMemory` adds `largestProgram`.
`scripts/box-memory-report.ts` reads fetched job records. No box was measured: that is step 3, on a release.

Acceptance:

```bash
pnpm exec rstest run src/browser-memory src/renderer-watchdog src/memory-readiness src/after-capture-cleanup src/clean-start scripts/box-memory-report
pnpm run typecheck
```

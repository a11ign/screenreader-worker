# A11-1046, step 1 of 4: each part of a start is timed, and the worker's own waits are signals

A capture marks each part of its start, `timeStart: true` adds NVDA's own stages, and four set waits or process
searches are replaced by signals. What a capture reads is unchanged. No box was measured: that is step 2.

Acceptance:

```bash
pnpm exec rstest run src/start-timing src/start-waits src/browser-close src/own-nvda/lifecycle src/taskkill
pnpm run typecheck
```

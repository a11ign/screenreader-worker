An abandoned capture (`renderer-over-limit`, `hard-timeout`) now holds the worker busy until its orphan `captureWithNvda` has ended. Before, `busy` was released at once, and the orphan stopped the next capture's NVDA and left it with only the worker's console window (`cmd.exe`, read as `terminal`). On A11-673's gate job the two captures that ran right after an abandonment (bostonglobe pass 1, w3schools pass 2) read that, and hold 463 of the 639 `other` units.

Acceptance:

```bash
pnpm exec rstest run --config rstest.config.ts src/abandoned-capture.test.ts src/after-capture-cleanup.test.ts src/in-flight-clears.test.ts src/code-version.test.ts
```

## What changed

- `src/abandoned-capture.ts` (new): `createAttemptTracker` (tracks each `captureWithNvda` attempt while it runs) and `releaseAfterCapture` (the handler's "may the next capture start?" decision).
- `src/server.ts`: both attempts of `captureWithLocalRecovery` are tracked; the handler's `finally` calls `createWorkerRelease`'s function, which reads the abandonment from the capture's own error; `/health.lastAbandoned`; no retry after the orphan was aborted.
- `src/worker-files.ts`: `abandoned-capture.ts` listed.

Closes A11-849

A capture and its one local retry now share one hard timeout (`CAPTURE_HARD_TIMEOUT_MS`), so the worker answers before the fleet client's 620 s wait ends and the fault and marks reach the job record. A recoverable fault that comes after more than half the budget is not retried: the 500 answer carries it, its marks and `retrySkipped`. The tests run the real `runCapture` with `captureWithNvda` stubbed; no box and no NVDA ran.

Acceptance:

```bash
pnpm install --frozen-lockfile
pnpm exec rstest src/retry-budget.test.ts src/earlier-attempts src/hard-timeout
pnpm run typecheck
pnpm run lint
```

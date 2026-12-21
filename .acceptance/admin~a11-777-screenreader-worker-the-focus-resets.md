`focusResetOutcome` now receives `startMoved` from the reset script and returns it on the `focusReset` mark (`true`/`false`, or `null` when not reported or untrusted). Its `why` names the temporary-element step, and `logSuppressed` counts the temporary element's bracketed focus events.

Acceptance:

```bash
bash -c 'set -euo pipefail; node --test src/focus-reveal.test.ts src/tab-walk.test.ts'
```

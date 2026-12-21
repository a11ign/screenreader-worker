A sweep that walks from the top records the page's first element once, and the capture protocol is 41.

Acceptance:

```bash
bash -c 'set -euo pipefail; pnpm install --frozen-lockfile; pnpm exec rstest run src/sweep-first-element.test.ts src/sweep-walk.test.ts src/sweep-step-plan-wiring.test.ts src/dialog-watch-wiring.test.ts'
bash -c 'set -euo pipefail; grep -q "CAPTURE_PROTOCOL_VERSION = 41" src/protocol-version.ts'
```

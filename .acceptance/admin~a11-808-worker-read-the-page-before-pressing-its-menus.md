A capture reads every sweep and the Tab walk before it presses anything, and the capture protocol is 40.

Acceptance:

```bash
bash -c 'set -euo pipefail; pnpm install --frozen-lockfile; pnpm exec rstest run src/press-last.test.ts'
bash -c 'set -euo pipefail; grep -q "CAPTURE_PROTOCOL_VERSION = 40" src/protocol-version.ts; grep -q "press-last.ts" src/worker-files.ts'
```

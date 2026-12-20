The Tab walk reloads the page first when probes changed its tab-stop count since load (A11-762 step 2 of 3, 18139/home.html: 278 vs 217 stops at walk start), records `walkStartReload`, and leaves captures with matching counts alone.

Acceptance:

```bash
bash -c 'set -euo pipefail; pnpm exec rstest run src/walk-start-reload.test.ts'
bash -c 'set -euo pipefail; grep -q "CAPTURE_PROTOCOL_VERSION = 36" src/protocol-version.ts'
```

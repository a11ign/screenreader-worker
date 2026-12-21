The worker drives NVDA through `@guidepup/guidepup` 0.41.1 (NVDA 2026.3.2). The acceptance tests run it against a fake
guidepup: the start options, liveness by speech rather than the open relay port, the 35 s stop bound, the NVDA version
folder, the redaction in `/diagnostics`, and a clean exit on a signal.

Needs Node 24.

Acceptance:

```bash
bash -c 'set -euo pipefail; pnpm install --frozen-lockfile; pnpm exec rstest run src/guidepup-lifecycle.test.ts src/worker-process.test.ts'
bash -c 'set -euo pipefail; grep -q "\"@guidepup/guidepup\": \"0.41.1\"" package.json; test ! -e src/speech-channel.ts'
```

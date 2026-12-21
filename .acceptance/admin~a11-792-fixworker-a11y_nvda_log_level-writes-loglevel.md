`A11Y_NVDA_LOG_LEVEL` wrote `[general] logLevel`, which NVDA 2026.1.1 ignores (it reads `loggingLevel`), and its level list lacked `IO` and wrongly allowed `WARNING` and `ERROR`. The worker now writes `[general] loggingLevel` with NVDA's five levels, and its module header says a reboot is needed for NVDA to read it.

Acceptance:

```bash
bash -c 'set -euo pipefail; pnpm run typecheck; pnpm exec rstest run src/nvda-logging.test.ts src/capture-settings.test.ts'
```

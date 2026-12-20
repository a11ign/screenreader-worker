`documentReady` records `pageTitle` (the spoken title minus the browser's window words) beside the unchanged `title`, and a `pageTargets` mark records the tabs open at that moment.

Acceptance:

```bash
bash -c 'set -euo pipefail; pnpm exec rstest run src/window-title.test.ts src/page-targets.test.ts src/document-ready.test.ts'
```

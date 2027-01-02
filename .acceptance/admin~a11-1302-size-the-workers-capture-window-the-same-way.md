A frozen capture's page is as high as an ordinary one, and a page timeline's read no longer waits 5 s after the window is sized. The real-Edge
half runs only on Windows (`src/capture-window-windows.test.ts`, CI job `powershell-windows`).

Acceptance:

```bash
set -euo pipefail
pnpm exec eslint src eslint.config.ts
pnpm exec rstest run src/browser-args.test.ts src/capture-window.test.ts src/capture-window-chromium.test.ts src/js-dialog-watch-openers.test.ts src/dialog-watch-wiring.test.ts src/frozen-page.test.ts
```

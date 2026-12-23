A profile whose last exit was a crash is recorded as clean before the launch, the launch passes
`--hide-crash-restore-bubble`, and a browser window that is not the page's refuses the capture by name at the start. No
screen reader or Edge runs here; what Edge does with them is in `docs/restore-window-a11-910.md`.

Acceptance:

```bash
bash -c 'set -euo pipefail; pnpm exec rstest run src/clean-exit src/browser-window-at-start src/browser-args src/profile-release src/foreign-window src/stale-screen-reader src/dialog-watch-wiring'
```

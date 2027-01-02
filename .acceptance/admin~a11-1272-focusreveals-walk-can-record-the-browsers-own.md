`probeFocusReveal`'s Tab walk stops where focus leaves the page, as `focusContext`'s does, so a browser control is no longer recorded as the page's (A11-1272). The capture protocol goes to 76.

Acceptance:

```bash
set -euo pipefail
pnpm exec rstest run src/focus-reveal-in-page.test.ts src/focus-reveal-walk-depth.test.ts src/focus-reveal.test.ts src/reveal-from-fresh-page.test.ts src/pre-walk-probes-hold.test.ts src/dialog-watch-wiring.test.ts src/frozen-page.test.ts
pnpm exec eslint .
```

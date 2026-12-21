The DOM census records how many headings and links lie behind an open native modal dialog (`behindModal`), and the structure self-check's failure for a page held by such a dialog says so, so "82 links" is no longer read as 82 reachable ones. The capture still fails (A11-801, step 2 of 3).

Acceptance:

```bash
bash -c 'set -euo pipefail; pnpm run typecheck; pnpm exec rstest run src/stale-screen-reader.test.ts src/earlier-attempts.test.ts src/earlier-attempts-wired.test.ts src/foreign-window.test.ts src/structure-self-check.test.ts src/dom-census-expression.test.ts'
```

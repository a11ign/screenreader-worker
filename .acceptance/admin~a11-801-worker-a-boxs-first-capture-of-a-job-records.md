The DOM census's `behindModal` now also counts the links behind an `aria-modal` dialog whose script made the rest of the page `inert` (page 18605), and both A11-801 write-ups record the two-box check (step 3 of 3).

Acceptance:

```bash
bash -c 'set -euo pipefail; pnpm run typecheck; pnpm exec rstest run src/dom-census-expression.test.ts src/structure-self-check.test.ts src/stale-screen-reader.test.ts'
```

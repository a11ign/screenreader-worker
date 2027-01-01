Every test file that rstest runs takes its functions from `@rstest/core`. Before, they imported `node:test`, and an adapter swapped rstest in. `before` and `after` are `beforeAll` and `afterAll`, and a `skip` option is `test.skipIf(…)`, since rstest does not read that option. Three files still import `node:test`, because Node's own runner starts them on Windows: `powershell`, `edge-thread-look-windows` and `edge-crash-dump-windows`. No program file changes.

Acceptance:

```bash
set -euo pipefail
pnpm exec eslint .
pnpm exec tsc --noEmit
test "$(git grep -lE '^import .* from "node:test";' -- src scripts | sort | tr '\n' ' ')" = "src/edge-crash-dump-windows.test.ts src/edge-thread-look-windows.test.ts src/powershell.test.ts "
pnpm exec rstest run src/ax-census.test.ts src/box-errors-capture.test.ts src/js-dialog-watch-openers.test.ts src/sealed-modal-chromium.test.ts
```

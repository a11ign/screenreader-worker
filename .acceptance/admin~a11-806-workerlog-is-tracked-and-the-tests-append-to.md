`worker.log` is no longer tracked and is ignored; `rstest.config.ts` sends the tests' server log (`A11Y_SERVER_LOG`) to a per-run temporary folder, so a full test run leaves no file in the checkout. CI checks the tree with `git status --ignored` after `pnpm test`.

Acceptance:

```bash
bash -c 'set -euo pipefail; test -z "$(git ls-files worker.log)"; git check-ignore worker.log'
bash -c 'set -euo pipefail; pnpm exec rstest run scripts/test-log-location.test.ts src/hard-timeout-diagnostics.test.ts; test -z "$(git status --porcelain --ignored | grep -vE "^!! (node_modules|dist|\.rstest)/$" | grep -v "^ \?[MADR?]" || true)"; test ! -e worker.log'
```

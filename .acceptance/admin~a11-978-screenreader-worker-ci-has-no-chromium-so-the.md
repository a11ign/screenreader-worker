# The browser tests run in a CI job of their own (A11-978)

- A new `browser-tests` job installs Chromium from a cache and runs the test files that drive it. `checks` installs no browser.
- With Chromium missing, that job fails and names each browser test that was skipped.
- `.github/workflows/chromium-cache.yml` saves the cache on `main`.

Acceptance:

```bash
pnpm exec rstest run scripts/browser-tests-ran.test.ts scripts/slow-tests.test.ts scripts/ci-windows-draft.test.ts || exit 1
out=$(mktemp -d)
files=$(node --import tsx scripts/browser-tests-ran.ts --list) || exit 1
A11Y_TEST_CHROMIUM=/nonexistent A11Y_RSTEST_SUMMARY_FILE="$out/summary.json" pnpm exec rstest run $(echo "$files") || exit 1
node --import tsx scripts/browser-tests-ran.ts "$out/summary.json" > "$out/judge.log" 2>&1
test $? -eq 1 && grep -q "::error::skipped: src/js-dialog-watch-cdp.test.ts :: " "$out/judge.log"
```

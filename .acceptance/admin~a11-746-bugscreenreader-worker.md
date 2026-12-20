Adds a real-Chromium regression test that the walk's focus reset sends the next Tab to the first control from a mid-page start, corrects `resetFocusToDocumentStart`'s doc comment, and records one NVDA capture (job fj-20261220T001601Z-17b2db) showing the first Tab lands on the first control. No shipped behaviour changes.

Acceptance:

```bash
bash -c 'set -euo pipefail; pnpm exec rstest run src/focus-reset-mid-page-cdp.test.ts 2>&1 | grep -E "VERDICT pass: 4 tests"'
bash -c 'set -euo pipefail; grep -q "Verdict: it lands on the first control" docs/focus-reset-under-nvda-a11-746.md || grep -q "lands on the first control" docs/focus-reset-under-nvda-a11-746.md'
```

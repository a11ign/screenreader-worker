# A test with a real browser may take 15 s in the browser job (A11-1292)

- `scripts/slow-tests.ts --partial`, which only the `browser-tests` job runs, fails a test over 15 s. The full run keeps 5 s.

Acceptance:

```bash
pnpm exec rstest run scripts/slow-tests.test.ts scripts/browser-tests-ran.test.ts
```

# A test over 5 s fails CI unless it is listed with a reason

Step 2 of 2 of A11-1086. CI, a check script and its list only; nothing shipped changes.

- `scripts/slow-tests.ts` reads the run's JSON report. It fails on an unlisted test over 5 s, an entry with no reason, an entry whose
  test is gone or took under 1 s, and an entry that the list of `HEAD^1` does not hold.
- `checks` in `ci.yml` runs it after the browser check, on a checkout of depth 2.
- `scripts/slow-tests.json` holds the first list.

The second command runs real tests, then judges their report: the two walks over 5 s in `held-timers-cdp-walks.test.ts` are listed, so the
only problems it may print are about entries of files that were not run.

Acceptance:

```bash
pnpm exec tsc --noEmit && pnpm exec rstest run scripts/slow-tests.test.ts scripts/browser-tests-ran.test.ts scripts/ci-windows-draft.test.ts
```

```bash
report=$(mktemp) && A11Y_RSTEST_SUMMARY_FILE="$report" pnpm exec rstest run src/held-timers-cdp-walks.test.ts && { node --import tsx scripts/slow-tests.ts "$report" 2>&1 | grep -v 'the run holds no such test' | { ! grep '::error::'; }; }
```

# A11-1151, step 3 of 3: what Windows kept, and the released worker on one box

`docs/browser-ends-in-capture-a11-1151.md` now says the exit code is missing, what was tried (Windows' records on four boxes and
12 captures on box 11 with worker 0.41.0) and that no cause is stated as known. `CLAUDE.md`'s smoke step says which release of
`screenreader-fleet` lacks the gate report. No code changes: the tests of step 1's rule are run again here. The Chromium
tests skip where no Chromium is installed.

Acceptance:

```bash
grep -q 'The exit code is missing, and no cause is stated as known' docs/browser-ends-in-capture-a11-1151.md
grep -q 'All seven lost words' docs/browser-ends-in-capture-a11-1151.md
grep -q 'fj-20261230T083718Z-2baf45' docs/browser-ends-in-capture-a11-1151.md
pnpm exec rstest run src/browser-ends-in-capture-chromium.test.ts src/box-errors.test.ts src/box-errors-capture.test.ts src/walk-start-reload.test.ts src/press-last.test.ts src/clean-start.test.ts
```

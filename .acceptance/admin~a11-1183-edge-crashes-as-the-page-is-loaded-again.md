The report of the crash by hand, the speed check and the walk-and-return loop on one trial box (A11-1183, step 3 of 3). Documents only. The box figures are fleet jobs named in the report; the block checks the tests the report leans on.

Acceptance:

```bash
test -f docs/edge-crash-after-walk-a11-1183.md && grep -q 'edge-crash-after-walk-a11-1183.md' docs/browser-ends-in-capture-a11-1151.md
pnpm exec rstest run clean-start keyboard-return-steps walk-return-loop edge-crash-dump box-errors-capture
```

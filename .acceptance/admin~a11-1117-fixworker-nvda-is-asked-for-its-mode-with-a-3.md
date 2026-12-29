# The box proof of not pressing NVDA in browse mode (A11-1117, step 2)

Records the one-box smoke and the box proof of `@a11ign/screenreader-worker@0.39.2`. Documentation only. The block runs
the tests of the three rules the boxes proved.

Acceptance:

```bash
grep -q 'fj-20261229T125508Z-0b22ba' docs/mode-by-sound-a11-1117.md
pnpm exec rstest run src/mode-sound src/browse-mode-proof
```

Records the real-NVDA reading of the configured pass fix (A11-852, step 2 of 2) in `docs/configured-pass-mode-a11-852.md` and corrects the cause and fix that `docs/configured-pass-focus-mode-a11-773.md` recorded. Documentation only: no source, test or package file changes. The reading itself is fleet jobs `fj-20261222T171237Z-164d4b` (baseline) and `fj-20261222T174117Z-251487` (trial); the block below checks the document is linked and that the tests of the fix it describes still pass.

Acceptance:

```bash
grep -q 'configured-pass-mode-a11-852.md' docs/configured-pass-focus-mode-a11-773.md
grep -q 'fj-20261222T174117Z-251487' docs/configured-pass-mode-a11-852.md
pnpm exec rstest run src/configured-*.test.ts
```

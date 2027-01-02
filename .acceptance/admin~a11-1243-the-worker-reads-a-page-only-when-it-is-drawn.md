The page-as-opened rules of A11-1243 are shown on a box, on the released worker (step 2 of 2): results in `docs/page-as-opened-a11-1243.md`.

Acceptance:

```bash
grep -n -A3 'Shown on a box' docs/page-as-opened-a11-1243.md
grep -c 'fj-20270102T01' docs/page-as-opened-a11-1243.md
pnpm exec rstest run src/page-settle src/escape-in-browse-mode src/document-focus
```

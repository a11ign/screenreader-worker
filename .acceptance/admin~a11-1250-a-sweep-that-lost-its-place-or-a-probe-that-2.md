# The only item under the caret and the hidden modal, shown on a box

Step 2 of 2: the released 0.52.0 on one box. Documentation only; the results are in
`docs/only-item-under-the-caret-a11-1250.md`, "Shown on a box".

The test mends of `845e6d0c`, reverted here, went to A11-1258.

Acceptance:

```bash
grep -n -A3 'Shown on a box (2 January 2027)' docs/only-item-under-the-caret-a11-1250.md
grep -c 'fj-20270102T08' docs/only-item-under-the-caret-a11-1250.md
npx rstest run src/only-item-under-the-caret.test.ts src/start-dialog-stays-open.test.ts src/dialog-at-start.test.ts
```

# The only item under the caret and the hidden modal, shown on a box

Step 2 of 2: the released 0.52.0 on one box; the results are in `docs/only-item-under-the-caret-a11-1250.md`, "Shown on a
box". Beside it, two mends to browser tests that removed this pull request from the merge queue: one DevTools port rule, and
a shorter poll test.

Acceptance:

```bash
grep -n -A3 'Shown on a box (2 January 2027)' docs/only-item-under-the-caret-a11-1250.md
grep -c 'fj-20270102T08' docs/only-item-under-the-caret-a11-1250.md
npx rstest run src/only-item-under-the-caret.test.ts src/start-dialog-stays-open.test.ts src/dialog-at-start.test.ts
npx rstest run src/test-cdp-ports.test.ts src/edge-freeze-chromium.test.ts src/held-timers-cdp-loads.test.ts
```

# The walk starts at the document, set immediately before the first Tab (A11-724)

The walk's final focus reset now runs inside `runTabWalk`, right before the first Tab, on every pass, with no branch on a dialog. `focusOrder` records `startedFromAtWalk` and `heldAtWalk`.

Acceptance:
```bash
pnpm exec rstest run src/walk-start-document.test.ts src/tab-probe-start-position.test.ts src/tab-walk-run.test.ts src/tab-walk.test.ts
```

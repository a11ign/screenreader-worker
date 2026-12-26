Refs A11-990

Step 1 of 3 (screenreader-worker): the worker records when a held page was hidden (`timersHeld.documents[].visibility`, `markedAtEpochMs`) and, just before `own-nvda-no-document`, what the page says and which windows are on the desktop (`noDocument`). No fix. `docs/held-page-hidden-a11-990.md` holds the captures.

Acceptance:

```bash
npx rstest run src/held-timers.test.ts src/document-focus.test.ts src/window-snapshot.test.ts src/worker-files src/code-version
pnpm run typecheck
pnpm run lint
# the note says the cause is not known and names the captures
grep -qF 'The cause is not known' docs/held-page-hidden-a11-990.md
grep -qF 'fj-20261226T073626Z-3202ff' docs/held-page-hidden-a11-990.md
```

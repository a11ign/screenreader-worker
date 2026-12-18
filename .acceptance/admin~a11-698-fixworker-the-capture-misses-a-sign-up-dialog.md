A capture now records whether a modal dialog was open at the start (`dialogAtStart`), and the Tab walk begins inside an open modal dialog instead of at the skip link. A page with no modal dialog is walked as before.

Acceptance:

```bash
pnpm exec rstest run src/dialog-at-start.test.ts src/dialog-at-start-cdp.test.ts src/dialog-at-start-capture.test.ts src/dialog-at-start-wiring.test.ts src/dialog-at-start-unreadable.test.ts src/tab-probe-start-position.test.ts
```

The Elements List cross-check (`crossCheckAgainstElementsList`) now calls `restoreBrowseMode` before it opens the list, so a focus-order walk that left NVDA in focus mode cannot make NVDA+F7 run in focus mode when the dialog, arrow and typing probes are off. The walk itself stays unrestored on purpose, because `probeDialogEscape` relies on what it leaves.

Acceptance:

```bash
pnpm exec rstest run src/elements-list-browse-mode.test.ts src/probe-browse-mode-restore.test.ts src/probe-navigation-order.test.ts
pnpm run typecheck
pnpm run lint
```

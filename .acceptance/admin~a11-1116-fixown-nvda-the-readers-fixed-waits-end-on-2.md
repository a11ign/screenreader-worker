A11-1116, step 2 of 2: the proof on a box. The documents hold the captures made before and after the waits ended on
signals, and what differs between them.

Acceptance:

```bash
grep -F 'fj-20261229T193857Z-1f8a19' docs/own-nvda-waits-a11-1116.md
grep -F '1,957 and 1,936 ms' docs/own-nvda-waits-a11-1116.md
grep -F '**Fixed** by A11-1116' docs/focus-left-in-frame-a11-1112.md
pnpm exec rstest run src/own-nvda/session.test.ts src/browse-mode-proof.test.ts
```

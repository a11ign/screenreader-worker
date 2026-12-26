# A11-997: NVDA+F5 again before the first sweep when the first was not confirmed

A capture whose first NVDA+F5 was not confirmed presses it again after the read-through, before the first sweep, where
browse mode is established. Step 1 of 2 of the plan; the captures of 18120 and 18124 need the release.

Acceptance:

```bash
pnpm exec rstest run src/refresh-before-sweeps.test.ts src/refresh-key-wiring.test.ts src/frozen-page.test.ts src/dialog-watch-wiring.test.ts
pnpm run typecheck
pnpm run lint
# the note keeps the cause as likely, not shown
grep -qF '**Likely cause:**' docs/buffer-before-sweeps-a11-997.md
```

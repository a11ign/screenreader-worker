# A press walk that stops early never reads as "no control changed" (A11-1219)

- A press walk ended by `focusModeStuck`, `browseModeNotEstablished`, `placeLost` or `silent`, with a field never offered or the field sweep itself cut short, says `observed.stateChanges.failed`.
- A walk that had offered every field of a whole sweep, or was stopped by the clock, says nothing new.

Acceptance:

```bash
pnpm exec tsc --noEmit && pnpm exec rstest run src/walk-errors.test.ts src/press-last.test.ts
```

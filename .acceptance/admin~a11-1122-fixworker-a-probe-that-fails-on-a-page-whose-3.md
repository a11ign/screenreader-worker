# The box proof of the second-Escape fix (A11-1122, step 4 of 4)

- `docs/live-text-a11-1122.md` records the proof on worker 0.39.11: smoke, then three captures each of 18164 and the generated page with our reader.
- No code changes.

Acceptance:

```bash
grep -q "fj-20261229T202824Z-1da2f4" docs/live-text-a11-1122.md && pnpm exec rstest run src/own-nvda/session.test.ts src/walk-errors.test.ts
```

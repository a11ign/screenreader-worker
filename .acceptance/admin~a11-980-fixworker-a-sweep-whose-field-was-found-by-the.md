# A11-980: a sweep whose focus read found the field goes back to its place on every path

With no key listener, or with the focus read finding a cross-origin frame, a sweep went on from where the page had put
NVDA's cursor, skipped items and said `complete`. It now goes back to its place first, reads the focus again before the
key, and is not complete when it cannot. A failed focus read moves nothing. Modelled; not run on a real NVDA.

Acceptance:

```bash
pnpm exec rstest run src/sweep-place.test.ts src/dialog-watch-wiring.test.ts
pnpm run typecheck
```

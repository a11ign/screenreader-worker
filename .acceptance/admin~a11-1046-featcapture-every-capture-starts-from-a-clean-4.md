# A11-1046, part of step 3 of 4: a UIA read fails and is made again, and one start mode

A capture NVDA read through UIA fails with `read-through-uia` and the worker's retry makes it again. The trial-only
`cleanStartMode` field is removed; `both-ahead` is the one mode. The figures are in `docs/clean-start-a11-1046.md`.

Acceptance:

```bash
pnpm exec rstest run src/read-through-uia src/clean-start src/start-timing-capture src/buffer-quiet
node --test src/read-through-uia-is-wired.test.ts src/after-capture-cleanup.test.ts
pnpm run typecheck
```

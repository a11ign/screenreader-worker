The browse-mode guard no longer needs NVDA to speak its mode: focus decides, and NVDA+Space is never pressed (A11-710, step 1 of 2).

Acceptance:

```bash
pnpm install --frozen-lockfile
pnpm exec rstest run src/browse-mode-guard.test.ts src/sweep-browse-mode.test.ts src/browse-mode-guard-cdp.test.ts
pnpm run typecheck
pnpm run lint
```

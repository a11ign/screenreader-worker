Reverts the frozen-page virtual-time hold (#135, A11-701) and the frame pump (#139, A11-707) forward, keeping #133, #134 and #136; the one-box smoke rule in CLAUDE.md stays. #137 (A11-704) is reverted too: it is built on the held clock and does not apply without it.

Acceptance:

```bash
pnpm install --frozen-lockfile
pnpm run build
test ! -e src/frozen-time.ts && test ! -e src/frozen-frames.ts
pnpm exec rstest run src/frozen-page.test.ts src/frozen-page-cdp.test.ts
pnpm run typecheck
pnpm run lint
pnpm test
```

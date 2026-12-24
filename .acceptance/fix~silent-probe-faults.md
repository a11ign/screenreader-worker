# Probes that could not ask say so, and a sweep goes back to its place

- A sweep whose focus read found a field, with no key cancelled, goes back to its place or says it lost it (A11-918).
- `dialogEvents` survives a route-change link that loads another document, and a focus reveal that ran out of time before its first Tab says so (A11-903).
- A probe that ran out of time or threw is `asked: false` (A11-913).
- CI installs Chromium and fails when a browser test is skipped (A11-925). That part is shown by this pull request's own `checks` job.
- The capture protocol goes from 52 to 53.

Acceptance:

```bash
pnpm install --frozen-lockfile && pnpm exec tsc --noEmit && pnpm exec rstest run src/sweep-place.test.ts src/focus-taken-by-scroll.test.ts src/pre-walk-probes-hold.test.ts src/dialog-watch-wiring.test.ts scripts/browser-tests-ran.test.ts
```

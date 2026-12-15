A page whose title NVDA says differently ("GOV.UK" is spoken as "GOV dot UK") no longer costs a foreground-window probe
on arrival and after the evidence. The foreign-window check allows extra spoken words only at a symbol of the page's
title. This proves the pure verdict and the fake-desktop calls only: no fleet capture is run here.

Acceptance:

```bash
pnpm install --frozen-lockfile
# no probe for a spoken symbol, the Copilot windows are still foreign, and the wrong-window gate is unchanged
pnpm exec rstest run src/foreign-window.test.ts src/capture-pure.test.ts
pnpm run lint
pnpm run typecheck
# the whole suite is the `gate` check's `checks` job
```

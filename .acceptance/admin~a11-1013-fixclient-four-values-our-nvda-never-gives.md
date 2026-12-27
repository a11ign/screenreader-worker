Two values our NVDA never gave and guidepup did (A11-1013), fixed for our NVDA only: on 18128 the reveal walk loads the page
again where its buffer refresh was refused for want of a document; on 18129 a sweep's `Control+End` waits for a quiet buffer.
18158's value follows guidepup's accidental reload and is not changed. `docs/four-values-a11-1013.md` gives each cause.
NVDA and the browser are scripted: what the boxes hear is what the After-merge captures test.

Acceptance:

```bash
pnpm exec rstest run src/reveal-from-fresh-page.test.ts src/sweep-end-anchor.test.ts src/own-nvda/session.test.ts src/browse-buffer-refresh.test.ts src/walk-start-reload.test.ts
pnpm exec tsc --noEmit
pnpm exec eslint src
```

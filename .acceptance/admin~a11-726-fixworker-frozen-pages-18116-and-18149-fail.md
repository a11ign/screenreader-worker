# A11-726: an unanswered walk stop is recorded unread, and a page whose blocked navigation swallowed its load event still opens

A Tab-walk stop whose NVDA read times out is listed in `focusOrder.unread` with its reason and the walk continues (three in a row end it `unanswered`); `navigateExisting` accepts a navigated frame that stopped loading on a `complete` document at the requested URL when the load event never comes (18149's shape, reproduced in a real Chromium).

Acceptance:

```bash
pnpm exec rstest run src/focus-read.test.ts src/tab-walk-unread.test.ts src/navigation-load.test.ts src/navigation-load-chromium.test.ts src/code-version.test.ts
pnpm run typecheck
pnpm run lint
```

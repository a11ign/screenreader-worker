# A key also waits while the text above the line gets longer or shorter (A11-1091, part of step 3 of 3)

- Text typed above a list of links passes no link over.
- Text above that changes at the same length, a style and a picture hold no key.

Needs a Chromium (`pnpm exec playwright install chromium`); without one those tests skip and say so.

Acceptance:

```bash
pnpm exec tsc --noEmit && pnpm exec rstest run src/page-caught-up src/own-nvda/session.test.ts
```

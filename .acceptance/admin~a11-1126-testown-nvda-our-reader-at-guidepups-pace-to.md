# Our reader at guidepup's pace, for measuring (A11-1126, step 1 of 2)

- `ownPace` on a request read by our NVDA holds each key call until the page is as old as it was in another reader's capture.
- Off unless sent: the same session, the same diagnostics object, the same keys.
- Where a probe looks at the page and then presses at once, the hold is taken before the look (ticket Decision, 2026-12-29).
- `scripts/own-pace.ts` makes a pace from two kept captures.
- No speech claim: the nine pages are read and the 34 units answered in step 2. The `checks` job runs the real-Chromium test.

Acceptance:

```bash
pnpm exec tsc --noEmit && pnpm exec rstest run src/own-nvda/pace src/page-clock-session.test.ts src/tab-walk-run.test.ts src/press-rest.test.ts scripts/own-pace.test.ts
```

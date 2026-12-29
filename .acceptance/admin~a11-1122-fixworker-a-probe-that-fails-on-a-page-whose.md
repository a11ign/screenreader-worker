# The second Escape on a page that never rests is judged with the first (A11-1122, part of step 4 of 4)

- The same key pressed again with nothing between is judged with the press before it, so the dialog probe's second Escape does not take the page's live text.
- The route probe marks the live-text log before its link can replace the document.
- The box proof of this fix needs its release: it is the rest of step 4.

Acceptance:

```bash
pnpm exec tsc --noEmit && pnpm exec rstest run src/own-nvda/session.test.ts src/walk-errors.test.ts
```

# A11-981: a page that takes the focus at every arrival at its top no longer uses up a key's sends

The second time a sweep loses its place at one item, one step proves it when the same element took the focus both times,
so the sweep does not leave the top of the page again. `src/sweep-place.test.ts` models the `:19027` graphic sweep,
`src/fixtures/focus-at-each-top/` is the page in Chromium, `docs/focus-taken-mid-sweep-a11-913.md` section 4 has the
evidence. It has not run on a real NVDA.

The Chromium tests need a Chromium (`npx playwright install chromium`); where none starts they skip and say so, and then
they have proven nothing.

Acceptance:
```bash
pnpm exec rstest run src/sweep-place src/quick-nav-press src/focus-taken-by-scroll src/browse-mode-guard src/sweep-browse-mode
pnpm exec tsc --noEmit
```

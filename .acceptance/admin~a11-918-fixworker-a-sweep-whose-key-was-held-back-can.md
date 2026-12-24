# A11-918: a sweep whose key was held back goes on from the last item read, or says it did not

After a cancelled quick-navigation key NVDA's cursor is at the field the page focused. The sweep now presses the opposite
command until what it hears proves its place, then repeats the key. A kind whose place cannot be had is swept once more; if
that fails too its list ends `placeLost` and `complete` is `false`. `src/sweep-place.test.ts` models the page and NVDA's
cursor, `docs/focus-taken-mid-sweep-a11-913.md` section 4 has the evidence.

The `quick-nav-press-chromium` tests need a Chromium (`npx playwright install chromium`); where none starts they skip and
say so, and then they have proven nothing.

Acceptance:
```bash
pnpm exec rstest run src/sweep-place src/quick-nav-press src/dialog-watch-wiring src/sweep-scope src/sweep-step src/per-sweep-fingerprint src/focus-in-frame src/focus-restore src/press-last src/sealed-modal-capture
```

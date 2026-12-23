# A11-915: a quick-navigation key the page would receive is cancelled and pressed again

While a sweep runs, the page's key listener cancels a printable key that reaches it, the worker leaves focus mode and
presses the key again (at most three times), and no letter lands in a field. The input watch now covers documents loaded
after it was installed. `docs/focus-taken-mid-sweep-a11-913.md`, section 4.

The `quick-nav-press-chromium` tests need a Chromium (`npx playwright install chromium`); where none starts they skip and
say so, and then they have proven nothing.

Acceptance:
```bash
pnpm exec rstest run src/quick-nav-press src/browse-mode-guard src/sweep-browse-mode src/typing-window src/sweep-step-plan-wiring src/focus-in-frame src/focus-restore src/press-last src/sealed-modal-capture
```

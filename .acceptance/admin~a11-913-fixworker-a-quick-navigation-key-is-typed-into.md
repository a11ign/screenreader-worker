# A11-913 step 1: no key is typed into a field the page focuses, and the probe's own text is not a stray key

The focus read before a quick-navigation key waits for the page's reaction to a scroll; the typing window closes when the typing has arrived. `docs/focus-taken-mid-sweep-a11-913.md` names the causes and the reproduction.

Acceptance:
```bash
pnpm exec rstest run src/focus-taken-by-scroll src/typing-window src/sweep-browse-mode src/probe-browse-mode-restore src/start-dialog-stays-open src/sealed-modal-capture src/press-last
```

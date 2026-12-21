# The configured pass and focus mode (A11-773)

Fleet job `fj-20261220T021712Z-2a020f` (A11-748): on `overlay-control` and `dialog-control`, four captures failed
`page-typed-into`, 152 `insertText "f"` into `input[text] q`, on worker `2d23761c8586acb1` (before PR 159).

**Cause.** After `applyFill`, DOM focus stays in `q`. A later walk's quick-navigation key that lands on `q` makes NVDA
turn focus mode on, and every later key is text. PR 159's `anchorForConfiguredPass` does not touch a landing mid-walk.

**Fix.** `guardedAdvance` (`src/configured-walk-focus.ts`) wraps each press of the fill, `open:` and `submit:` walks. A
`types` verdict plus an announcement naming the focused element's computed accessible name sends Escape
(`configuredWalkFocusExit`); the first typed key ends the walk (`configuredWalkTyped`).

**Not re-read on real NVDA.** The plan's first step (trial a release with PR 159 on a box) was not run: it needs the
control plane's trial deploy. The re-capture of the eight cases on a release with this fix is the follow-up.

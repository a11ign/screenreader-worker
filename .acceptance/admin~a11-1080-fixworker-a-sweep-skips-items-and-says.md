# A11-1080: a sweep goes back to its place when the page moves the focus to any element

A page that focused a button or a link mid-sweep moved NVDA's cursor, and the sweep skipped items and said `complete: true`.
The focus read now tells a moved focus from one that was there all along, the sweep goes back to its place, and the row the
move left in doubt is read again.

Not proven here: the real NVDA. The cursor rule is read from NVDA's source and modelled. The Chromium tests skip where there
is no Chromium.

Acceptance:
```bash
pnpm exec tsc --noEmit
pnpm exec rstest run src/focus-moved-mid-sweep src/sweep-place src/sweep-browse-mode src/sweep-meeting src/quick-nav-press src/browse-mode-guard src/dialog-watch-wiring src/frozen-page
```

---
"@a11ign/screenreader-worker": patch
---

The page census counts only the links a visitor can meet, as it counts headings: a link the browser does not render, or in an `[inert]` subtree, is left out of `link` and counted in the new `linkHidden`, so a page whose only links are hidden is no longer failed as `structure-sweeps-skipped`. `behindModal` gains `linkCounted`. Capture protocol 45.

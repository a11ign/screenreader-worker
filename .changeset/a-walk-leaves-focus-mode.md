---
"@a11ign/screenreader-worker": patch
---

The configured pass's quick-navigation walks (fill, `open:`, `submit:`) use one guarded advance (A11-773). When a press lands on the text field that holds DOM focus (matched by its computed accessible name, read through CDP's Accessibility domain), NVDA is passing keys through, and the advance sends NVDA's Escape to leave focus mode, marked `configuredWalkFocusExit`. A walk stops at the first typed key (`configuredWalkTyped`), so a regression costs one key, not 150. A11-748's job typed 152 `f` into `q` on the pages whose panel stays open.

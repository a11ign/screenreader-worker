---
"@a11ign/screenreader-worker": patch
---

The configured pass no longer presses Escape where focus is already in browse mode, so a panel that closes on Escape stays open between `open:` and the submit. Every anchor of the pass is marked `configuredEscape`.

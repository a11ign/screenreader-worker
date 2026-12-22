---
"@a11ign/screenreader-worker": patch
---

The worker drives guidepup through its own `ScreenReaderSession` interface. The same calls reach guidepup, with the same arguments, in the same order (A11-814).

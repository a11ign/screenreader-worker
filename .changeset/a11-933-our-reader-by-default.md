---
"@a11ign/screenreader-worker": minor
---

A capture that names no `screenReaderBackend` is read by our own NVDA, not guidepup (A11-933). A worker without our NVDA refuses it with `own-nvda-not-installed`. `"guidepup"` still picks guidepup, and `A11Y_SCREEN_READER_BACKEND=guidepup` in the worker's environment makes it the default there. A deploy takes our NVDA's build 52845626691, whose garbage collector runs on NVDA's main thread alone.

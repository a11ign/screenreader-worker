---
"@a11ign/screenreader-worker": minor
---

A read-through that heard only `blank` lines is no longer a success, with either backend: it is read once more and then fails with `read-only-blank`.

With `screenReaderBackend: "own"`, the worker asks NVDA which mode it is in before each read-through and returns it to browse mode, failing with `own-nvda-focus-mode` when it cannot; a page that focuses an editor as it loads was read as two `blank` lines. It needs a build of our NVDA whose add-on sends `mode`; an older one fails with `own-nvda-build-outdated`. `ownStepPauseMs` (0 to 1000, `own` only) slows the session for experiments.

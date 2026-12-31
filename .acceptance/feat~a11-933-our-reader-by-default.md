# Our own NVDA reads a capture that names no reader

`DEFAULT_BACKEND` is `"own"`: a request without `screenReaderBackend` is read by our own NVDA, and `"guidepup"` still picks guidepup. A worker without our NVDA refuses such a request with `own-nvda-not-installed` and never reads with guidepup unasked.

Until a capture has chosen a reader, a warm-up starts the default one, so a worker is not `ready` on guidepup alone.

The list of builds a deploy takes has build 52845626691 (commit ccba0b1c), the one the final comparison was read with.

Declared gap: guidepup's package stays installed, for the window functions and for `"guidepup"`. Taking it out is later work.

Acceptance:

```bash
npx rstest run src/screen-reader-backend.test.ts src/screen-reader-backend-request.test.ts src/own-nvda-build.test.ts src/screen-reader-selection.test.ts
```

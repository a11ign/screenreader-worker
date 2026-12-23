Refs A11-903

Step 2 of 4: our NVDA's session takes its mode from the add-on's `mode`, the worker reads only in browse mode and checks it, and a read-through of only `blank` lines fails with either backend. The add-on is a fake here; no real NVDA ran.

Acceptance:

```bash
pnpm exec rstest src/own-nvda src/read-in-browse-mode src/blank-transcript src/screen-reader
pnpm run typecheck
pnpm exec eslint .
```

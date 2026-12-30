# Our NVDA keeps a log, and a log that is off is said to be off

Our own reader starts NVDA with `--log-level 20` (INFO), which wins over the `loggingLevel` of the configuration it copies. A timed start keeps its debug level and its file.

A log from the start of NVDA that ends before "Using Python version" was turned off by the configuration: the `edgeFrozen` mark says `log-off` for it, not `not-frozen`.

Declared gap: NVDA's watchdog sees only what runs inside a core pump, so a freeze outside one is still told as `not-frozen`. Whether that happens is not known yet.

Acceptance:

```bash
npx rstest run src/nvda-frozen-stack.test.ts src/own-nvda/lifecycle.test.ts
```

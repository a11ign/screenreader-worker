# A11-1161 step 2: a frozen Edge says what it waits for, and its capture is taken again

A browser whose process runs and whose DevTools port is silent fails the attempt as `edge-frozen` within a minute, with an `edgeFrozen` mark,
and the capture is taken again on a fresh Edge once the frozen attempt has stopped. The look at Edge's window thread runs on real Windows in CI
(`powershell-windows`).

Acceptance:

```bash
npx rstest run src/edge-freeze src/edge-thread-look.test.ts src/cdp-calls src/box-errors src/abandoned-capture src/worker-recovery src/clean-start.test.ts
```

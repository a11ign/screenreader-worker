Refs A11-692

A Tab walk whose page target stops answering ends as `browser-lost` and fails the capture with the recoverable fault `browser-lost`, so the worker retakes it once, instead of recording the worker's console window as page stops.

Acceptance:

```bash
pnpm exec rstest run src/tab-walk.test.ts src/worker-recovery.test.ts src/focused-identity.test.ts src/capture-pure.test.ts
```

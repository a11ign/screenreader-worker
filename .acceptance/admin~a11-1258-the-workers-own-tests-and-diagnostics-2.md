# Step 2 of 4 of A11-1258, the worker's half: one port rule for the test files, and a shorter poll test

Taken over from #319 by the ticket's Decision of 2 January 2027. Test code only: no change to what the worker does.

Acceptance:

```bash
npx rstest run src/test-port.test.ts src/held-timers-cdp-loads.test.ts src/held-timers-cdp-hidden.test.ts src/edge-freeze-chromium.test.ts src/dialog-watch-capture-chromium.test.ts
```

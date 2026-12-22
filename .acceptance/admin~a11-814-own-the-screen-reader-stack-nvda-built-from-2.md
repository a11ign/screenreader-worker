Refs A11-814

Step 6 of 13: our own backend in the worker. A capture that asks for `screenReaderBackend: "own"` is read by our NVDA through its add-on's protocol 2, behind the same `ScreenReaderSession` as guidepup, which stays the default. No box was used and no NVDA ran: the add-on is a fake, so these prove the worker's half of the protocol, not what NVDA says.

Acceptance:

```bash
pnpm exec rstest src/own-nvda src/screen-reader-backend.test.ts src/screen-reader-backend-request.test.ts src/screen-reader-selection.test.ts src/screen-reader-session.test.ts
pnpm run typecheck
pnpm exec eslint .
```

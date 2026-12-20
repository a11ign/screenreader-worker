A capture whose page leaves for the browser's own error page during the capture now fails with the fault `ended-on-error-page` instead of being saved as a success (A11-750; the space.com page of A11-641's production exam).

At the end of the capture's phases, `failIfEndedOnErrorPage` reads the end document and refuses a `chrome-error://` document, or a completed response with status 0 or outside 2xx. It never refuses on an address change alone, on a pending response, on no answer from CDP, or on a non-http(s) request. It marks `endDocument` every time.

Acceptance:

```bash
pnpm test -- ended-on-error-page browser-error-page capture-faults structure-self-check dialog-watch-capture-core
pnpm run typecheck
pnpm run lint
```

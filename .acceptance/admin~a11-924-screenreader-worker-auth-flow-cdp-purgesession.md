# A11-924: navigation waits that miss what the browser said

`navigateExisting` sends `Page.navigate` only after `Page.enable` is answered (or 5 s have passed). Both DevTools clients fail at once
when the browser closes the connection. The login driver's `Page.navigate` has the navigation's own 30 s limit.

The two real-Chromium checks need a Chromium (`pnpm exec playwright install chromium`); without one they skip and say so.

Acceptance:

```bash
pnpm exec rstest src/navigation-enable src/navigate-acknowledged src/auth-flow src/capture-auth src/navigation-load src/resolved
pnpm run typecheck
pnpm exec eslint .
```

A Tab walk after a reload confirms its start at the top of the page before it records a stop, and a walk that goes round says which run it repeated (A11-1220, step 1 of 2).

Acceptance:

```bash
pnpm exec rstest run walk-start tab-walk tab-probe-start-position start-dialog dialog-at-start dialog-watch
```

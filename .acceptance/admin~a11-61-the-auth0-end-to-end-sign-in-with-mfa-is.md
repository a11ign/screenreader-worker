# A11-61 step 2 of 4: the worker types codes only from its own windows, and writes its own trail

The CLI and the worker sign in at the same moment with one authenticator seed. The worker now types only codes of odd
30 s windows and never one window twice in a process (the CLI takes the even ones in step 3). A wait for a window does
not count against the 90 s login budget. With `A11Y_WORKER_AUTH_TRAIL_FILE` set, every login loop is written to it,
signed in or not, with each code's window, the time it was typed and how long it waited, and no typed value.

All of it runs on a fake clock. No real tenant is signed in to here: that is step 4's run.

Acceptance:
```bash
pnpm exec rstest run src/totp src/auth-flow src/screen-loop src/retry-budget
```

# A11-1071, step 1 of 3: the Tab walk ends by what it does, and the hard timeout fits a full walk

A walk that has ended is recorded whatever the clock says. A press that does not answer within 30 s fails the capture with
`focus-walk-deadline` and sends no further key. The walk's clock limit is 225 s after the later of its start and the capture's
deadline, at most 240 s after the deadline, and 10 s before the attempt is abandoned; the hard timeout is 720 s. No capture was made on a box: the trial captures are step 3.

Acceptance:

```bash
pnpm exec rstest run src/tab-walk src/press-last src/focus-walk-document src/hard-timeout-diagnostics src/dialog-watch-capture-core
pnpm run typecheck
```

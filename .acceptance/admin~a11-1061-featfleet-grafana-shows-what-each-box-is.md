# A11-1061, step 2 of 2: a box keeps its own errors and tells them on `/health`

`recentErrors` lists a reader or browser that died or did not start, a crash of the capture server and a disk under 5 GB,
kept in `box-errors.json` beside the log. `src/fixtures/recent-errors.json` is the shape `control` reads. No fleet job.

Acceptance:

```bash
pnpm exec rstest run box-errors worker-files server-log
pnpm run typecheck
```

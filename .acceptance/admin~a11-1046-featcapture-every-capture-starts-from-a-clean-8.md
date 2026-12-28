# A11-1046, step 4: a load before a probe or the presses is made only where the page is not as loaded

Focus and scroll are put back and the page is compared with its last load. A page that differs, or cannot be read, is
loaded as before, and the capture's mark says why. No box was measured: the comparison with and without the loads needs
a release.

Acceptance:

```bash
pnpm exec rstest run src/page-state-watch src/press-last src/walk-start-reload src/focus-reveal src/reveal-from-fresh-page src/tab-walk-run
pnpm run typecheck
```

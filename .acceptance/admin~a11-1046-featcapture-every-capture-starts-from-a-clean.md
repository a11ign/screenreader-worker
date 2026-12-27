# A11-1046, step 2 of 4: every capture starts from a clean state

Each capture gets its own NVDA, Edge and profile copy on both backends, the next pair is made ready after the answer, and the
result says what happened. The figures measured before the code are in `docs/clean-start-a11-1046.md`. The build itself is not
measured on a box: that is step 3.

Acceptance:

```bash
pnpm exec rstest run src/clean-start src/prepared-start src/seed-profile src/clean-capture src/clean-exit src/clean-probes-record src/press-last src/start-timing src/js-dialog-watch-openers src/after-capture-cleanup
pnpm run typecheck
```

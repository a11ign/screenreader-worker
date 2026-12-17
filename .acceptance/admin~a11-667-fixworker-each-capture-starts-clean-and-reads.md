Each capture starts with no browsing history (page-state stores deleted before a fresh Edge launch), is launched with reduced motion and no smooth scrolling, has its animations paused, and the Tab walk waits for scrolling to settle before NVDA is asked.

Acceptance:
```bash
pnpm exec rstest run src/clean-capture.test.ts src/browser-args.test.ts src/focus-walk-document.test.ts src/tab-probe-start-position.test.ts
```

Result: all pass. With `capture-setup.ts`, `capture-probes.ts`, `capture-core.ts` and `browsers.ts` restored to `main`, 5 tests fail (launch flags, clear-and-launch-fresh, settle between Tab and read, calm calls).

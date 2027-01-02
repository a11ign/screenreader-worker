# The held clock's pile test counts every frame that waited

The test of a held clock's pile of frame callbacks now checks each ask counted before the move: all of them ran, with one timestamp. Before, the fixture recorded at most 30,000 timestamps, so a test process that was late to look failed the test although the clock had not split the pile. Only the test and its fixture change.

It needs a Chromium and skips without one: check that the run says 1 passed.

Acceptance:

```bash
npx rstest run src/held-timers-cdp-frames.test.ts -t "frames asked by real tasks"
```

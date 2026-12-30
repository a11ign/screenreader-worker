# A11-1151: a capture whose browser is lost is taken again, and the crash says its exit code

A capture whose browser process has ended, or no longer answers `/json/list`, fails as `browser-lost` instead of being answered
`200` / `done`; the worker's existing retry takes it again. A `browser-crashed` entry says `exitCode` and `during`.
`docs/browser-ends-in-capture-a11-1151.md` says what the records show. The Chromium tests skip where no Chromium is installed.

Acceptance:

```bash
pnpm exec rstest run src/browser-ends-in-capture-chromium.test.ts src/box-errors.test.ts src/box-errors-capture.test.ts src/walk-start-reload.test.ts src/press-last.test.ts src/clean-start.test.ts
pnpm exec tsc --noEmit
pnpm exec eslint src
```

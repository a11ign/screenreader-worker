# A11-900: the earlier-attempts `runCapture` test waits for the capture's clean-up

`src/earlier-attempts-run-capture.test.ts` ended while `runCapture` was still ending its browser. A fault there (as with the unheard
`spawn cmd ENOENT` before `77c5aaa`) then stopped the test worker after the file had finished, with a message that names no file. Each
capture in the file now waits for the clean-up's marks. No production code changes.

The check below passes on a sound tree. To see it fail: remove the `.on("error", ...)` listener on the `cmd` spawn in `closeBrowser`
(`src/capture-setup.ts`) and run the first file; it reads `Worker exited unexpectedly (code=7)`.

Acceptance:

```bash
pnpm exec rstest run src/earlier-attempts-run-capture.test.ts src/js-dialog-watch-run-capture.test.ts src/taskkill-spawn-failure.test.ts
```

Closes A11-743

A capture records a page dialog that opens or closes while it runs: `dialogEvents` (`dialogOpened` / `dialogClosed`) in the shape `@a11ign/screenreader-worker/capture-events` defines for the worker and Foresay. Protocol 33 -> 34. Native alert/confirm is unchanged (A11-737). Not deployed.

Acceptance:

```bash
set -e
pnpm install --frozen-lockfile
pnpm exec rstest run src/capture-events.test.ts src/dialog-watch.test.ts src/dialog-watch-chromium.test.ts src/dialog-watch-wiring.test.ts src/dialog-watch-capture-core.test.ts src/dialog-watch-capture-chromium.test.ts src/tab-walk-run.test.ts
pnpm exec rstest run src/js-dialog-watch.test.ts src/js-dialog-watch-capture-core.test.ts src/js-dialog-watch-openers.test.ts src/js-dialog-watch-run-capture.test.ts
pnpm run build
node -e 'import("./dist/capture-events.mjs").then((m) => console.log(m.DIALOG_EVENT_SCHEMA.required.join(",")))' | grep -qx 'event,step,atMs,role,name,modal,focusMovedIn,trigger'
```

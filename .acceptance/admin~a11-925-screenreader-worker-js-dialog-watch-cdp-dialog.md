The test "a dialog already open when the watch attaches is NOT re-reported by Chromium" no longer sleeps 1.5 s and hopes the dialog is open. It navigates through a first DevTools client, waits for that client to be sent `Page.javascriptDialogOpening`, and only then attaches the watch.

It pins what happens with a dialog really open: no re-report, the dialog stays open, and the watch leaves only its `jsDialogWatchFailed` mark ("CDP: no reply to Page.enable").

No release: a test and its test harness only.

Acceptance:

```bash
bash -c 'set -euo pipefail; for i in 1 2 3 4 5 6 7 8 9 10; do out=$(npx rstest run src/js-dialog-watch-cdp.test.ts 2>&1) || { echo "$out"; exit 1; }; echo "$out" | grep -q "VERDICT pass: 2 tests in 1 file --" || { echo "$out"; exit 1; }; done'
```

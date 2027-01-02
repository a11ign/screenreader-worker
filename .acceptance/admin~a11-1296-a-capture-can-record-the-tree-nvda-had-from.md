# A recorded capture says whether its record is whole, and keeps the order of its events

Step 2 of 3 of A11-1296. With `ownTreeRecording: true`, the answer and the diagnostics carry `treeRecording` (buffers sent,
dropped and cut, keys with no buffer, each missing checkpoint with its reason) and `ownNvdaRecord` carries `order`. Without
the field nothing changes. The add-on build of run 53285203757 is listed. Unchecked on a box until step 3.

Acceptance:

```bash
npx rstest run src/own-nvda src/screen-reader-backend.test.ts src/screen-reader-backend-request.test.ts src/start-timing-capture.test.ts src/own-nvda-build.test.ts src/request-fields.test.ts src/worker-files.test.ts src/clean-start.test.ts src/prepared-start.test.ts
```

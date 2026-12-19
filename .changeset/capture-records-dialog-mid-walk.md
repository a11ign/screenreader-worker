---
"@a11ign/screenreader-worker": minor
---

A capture records a page dialog that opens or closes while it runs (A11-743). Every capture carries `dialogEvents`: `dialogOpened` / `dialogClosed` with `step` (Tab presses sent so far, `null` outside the walk), `atMs`, `role`, `name`, `modal`, `focusMovedIn` and a `trigger` guess, from a page-side MutationObserver log. The shape is defined once in the new `@a11ign/screenreader-worker/capture-events` subpath (`DialogEvent`, `isDialogEvent`, `DIALOG_EVENT_SCHEMA`), the one Foresay (A11-742) emits too. `CAPTURE_PROTOCOL_VERSION` 33 -> 34. A native alert/confirm still fails the capture as before (A11-737).

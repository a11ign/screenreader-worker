---
"@a11ign/screenreader-worker": patch
---

A capture records `dialogAtStart` (a mark on every capture, and on `focusOrder`: `{ open, name, walkBeganInside }`), and the Tab walk begins inside an open modal dialog (`role=dialog|alertdialog` with `aria-modal="true"`, or a `:modal` `<dialog>`) instead of at the top of the document, where the first Tab landed on the skip link. `focusOrder.focusReset.scope` says `dialog` or `document`. `CAPTURE_PROTOCOL_VERSION` 29 to 31.

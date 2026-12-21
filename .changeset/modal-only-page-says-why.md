---
"@a11ign/screenreader-worker": patch
---

The DOM census (`pageState`) gains `behindModal` (`{ heading, link }`, or `null`): the headings and links outside an open native `showModal()` dialog, which the browser makes inert. A page held by one (page 18605: 1 heading and 82 links in the document, 1 and 1 in the tree) still fails `structure-sweeps-skipped`, but the message and the `structureSelfCheck` mark now say how many are behind the dialog. `aria-modal` dialogs, which leave the page whole, report `null`. No `CAPTURE_PROTOCOL_VERSION` change: nothing reads the field as evidence (A11-801).

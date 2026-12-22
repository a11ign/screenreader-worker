---
"@a11ign/screenreader-worker": patch
---

A dialog that opens with a field focused is read (A11-820). Getting focus out of the field left it on `body`, from where NVDA's quick navigation does not go into a modal, so the capture failed with an empty structure. Focus now stays in the dialog: on the dialog element, or on its first button or link. `CAPTURE_PROTOCOL_VERSION` is 44.

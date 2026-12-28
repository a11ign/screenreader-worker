---
"@a11ign/screenreader-worker": patch
---

A capture NVDA read through UIA, not from a virtual buffer, now fails as `read-through-uia` and is made again (A11-1046). It is known from NVDA answering the frame key "Not supported in this document", on either backend, and from our NVDA's add-on, on a build that says which API it reads through.

---
"@a11ign/screenreader-worker": minor
---

Every capture now starts from a clean state, on both screen-reader backends (A11-1046): its own NVDA, its own Edge and its own
copy of a profile made once per Edge version. A successful capture answers first, then the worker ends both and prepares the next
pair. NVDA+F5 is not pressed on the first document. `focusContext` and `focusReveal` run last in the focus pass, each on a freshly
loaded page. The result carries a `cleanStart` record and `CAPTURE_PROTOCOL_VERSION` rises, so cached captures are taken again.

`reuseScreenReader`, `reuseBrowser`, `A11Y_REUSE_NVDA` and `A11Y_REUSE_BROWSER` are still accepted and change nothing. A new
request field, `cleanStartMode`, is for the trial only.

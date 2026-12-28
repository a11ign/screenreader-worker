---
"@a11ign/screenreader-worker": patch
---

After a Tab walk that left the page, `focusContext` no longer loads it a second time, and our NVDA now needs an add-on that says `documentApi` (run 52179708849). `CAPTURE_PROTOCOL_VERSION` 60.

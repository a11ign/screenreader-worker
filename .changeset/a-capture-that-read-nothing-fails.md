---
"@a11ign/screenreader-worker": patch
---

A capture that read nothing of its page no longer answers 200 (A11-1076, A11-1073). Two new faults, both retried once: `page-never-drew` (the load event did not come and the HTML was still arriving, or the browser shows nothing) and `page-not-read` (no line, or only the title, the address and `blank`, while the browser has content). `CAPTURE_PROTOCOL_VERSION` 60 -> 61: an earlier capture may be of a page that never drew or was not read.

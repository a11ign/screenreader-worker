---
"@a11ign/screenreader-worker": patch
---

A frozen page's idle wait no longer runs to its 10 s limit on a `fetch` body the page does not read, for which Chromium
reports no end: an answered fetch stops counting once nothing of its answer has come for 500 ms, and counts again when
more does. A body the page reads that pauses for about 1 s or more, between its headers and its first part or between two parts, is no longer waited for. The
`frozenPage` mark's `idle` gains `unread`, the number of fetches left out this way, present only when above 0.

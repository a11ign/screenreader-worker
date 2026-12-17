---
"@a11ign/screenreader-worker": minor
---

A capture now records the page's document height, scroll position and link count just before and just after the structure sweep, on one `sweepPageExtent` diagnostics mark. NVDA's caret scrolls the page as it sweeps, so a page that loads more as it is scrolled (infinite scroll) grows under the sweep; the mark lets the measure tell that apart from a prediction fault. It holds readings only, with no verdict. A failed read is `{ error: "not measured" }`, and a sweep that left the site records `after: { error: "left the site" }` with no second read. Nothing NVDA hears changes, and `CAPTURE_PROTOCOL_VERSION` is unchanged.

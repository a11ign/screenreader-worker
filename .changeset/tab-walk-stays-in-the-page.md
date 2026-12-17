---
"@a11ign/screenreader-worker": minor
---

The Tab walk stays in the page. It ends the moment focus leaves the page's document (`stop: "left-page"`, with `leftPageBy: "cdp" | "phrase"`) and records none of Edge's own controls (Search tabs, New Tab, Back, Refresh, Not secure, the address bar and the rest). It ends a lap on the first element's identity (backend node id and frame path) rather than on the spoken words, with the phrase test only inside a cross-origin frame; 150 stays as a safety cap. Every walk starts from the document start (a temporary focusable element is focused and removed, not just a blur), and the mark's `startCheck` says whether the first Tab landed in the page. An empty walk is retried once, and a second empty one carries `emptyReason`, on the mark and on `observed.focusOrder`.

`CAPTURE_PROTOCOL_VERSION` moves from 25 to 26. Captures cached at 25 are not reused.

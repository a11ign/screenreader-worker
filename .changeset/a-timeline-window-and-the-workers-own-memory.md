---
"@a11ign/screenreader-worker": minor
---

`pageTimeline` also takes a window of capture marks, `{ "from": "<mark>", "to": "<mark>" }`, so a long capture's record can hold
the sweep or the route change asked about. Each `rendererMemory` mark says what the worker's own node process holds. A
frozen page's idle wait no longer counts `blob:`, `data:` and `about:` requests, and the `browseBufferFresh` mark no longer claims a
new window was launched (A11-1245).
